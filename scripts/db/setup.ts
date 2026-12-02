// npm run db:setup — migrations, admin user, gallery bucket, seed check.
// Safe to run any number of times. Never deletes anything.
import { createClient, type SupabaseClient, type User } from "@supabase/supabase-js";
import type pg from "pg";
import { adminEmailList } from "../../lib/admin-auth";
import { connectToDatabase, runMigrations, runScript } from "./cli";
import { describeHost, requireEnv } from "./env";

export const EXPECTED_TABLES = [
  "settings",
  "bookable_hours",
  "acts",
  "bookings",
  "booking_acts",
  "reviews",
  "blocked_periods",
  "enquiries",
  "gallery_items",
] as const;

const BUCKET = "gallery";

type Outcome = { item: string; result: "created" | "already existed" | "updated" | "ok" };

async function listAllUsers(supabase: SupabaseClient): Promise<User[]> {
  const users: User[] = [];
  const perPage = 1000;
  for (let page = 1; ; page++) {
    const { data, error } = await supabase.auth.admin.listUsers({ page, perPage });
    if (error) throw new Error(`Could not list Supabase Auth users: ${error.message}`);
    users.push(...data.users);
    if (data.users.length < perPage) return users;
  }
}

async function ensureAdminUsers(
  supabase: SupabaseClient,
  adminEmails: string[],
  outcomes: Outcome[],
): Promise<void> {
  const users = await listAllUsers(supabase);
  const admins: User[] = [];

  for (const [i, adminEmail] of adminEmails.entries()) {
    // Addresses are never printed, only their position in ADMIN_EMAIL.
    const label =
      adminEmails.length === 1
        ? "Admin user (ADMIN_EMAIL), confirmed"
        : `Admin user ${i + 1} of ${adminEmails.length} (ADMIN_EMAIL), confirmed`;
    const admin = users.find((u) => (u.email ?? "").trim().toLowerCase() === adminEmail);

    if (!admin) {
      const { error } = await supabase.auth.admin.createUser({ email: adminEmail, email_confirm: true });
      if (error) throw new Error(`Could not create admin user ${i + 1}: ${error.message}`);
      outcomes.push({ item: label, result: "created" });
      continue;
    }
    admins.push(admin);
    if (!admin.email_confirmed_at) {
      const { error } = await supabase.auth.admin.updateUserById(admin.id, { email_confirm: true });
      if (error) throw new Error(`Could not confirm admin user ${i + 1}: ${error.message}`);
      outcomes.push({ item: label, result: "updated" });
    } else {
      outcomes.push({ item: label, result: "already existed" });
    }
  }

  const others = users.filter((u) => !admins.includes(u)).length;
  if (others > 0) {
    console.warn(
      `\nWARNING: ${others} other user${others === 1 ? "" : "s"} exist${others === 1 ? "s" : ""} in Supabase Authentication. ` +
        `Only the admin users should exist. This script never deletes users: check Authentication > Users ` +
        `and make sure "Allow new users to sign up" is off.`,
    );
  }
}

async function ensureGalleryBucket(
  supabase: SupabaseClient,
  outcomes: Outcome[],
): Promise<void> {
  const { data: buckets, error } = await supabase.storage.listBuckets();
  if (error) throw new Error(`Could not list Storage buckets: ${error.message}`);
  const bucket = buckets.find((b) => b.id === BUCKET || b.name === BUCKET);

  if (!bucket) {
    const { error: createError } = await supabase.storage.createBucket(BUCKET, { public: true });
    if (createError) throw new Error(`Could not create the ${BUCKET} bucket: ${createError.message}`);
    outcomes.push({ item: `Storage bucket "${BUCKET}" (public read)`, result: "created" });
  } else if (!bucket.public) {
    const { error: updateError } = await supabase.storage.updateBucket(BUCKET, { public: true });
    if (updateError) throw new Error(`Could not make the ${BUCKET} bucket public: ${updateError.message}`);
    outcomes.push({ item: `Storage bucket "${BUCKET}" (public read)`, result: "updated" });
  } else {
    outcomes.push({ item: `Storage bucket "${BUCKET}" (public read)`, result: "already existed" });
  }
}

async function verifySchemaAndSeed(client: pg.Client, outcomes: Outcome[]): Promise<void> {
  const { rows: tables } = await client.query<{ table_name: string; rls: boolean }>(
    `select c.relname as table_name, c.relrowsecurity as rls
       from pg_catalog.pg_class c
       join pg_catalog.pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and c.relkind = 'r' and c.relname = any($1::text[])`,
    [EXPECTED_TABLES as unknown as string[]],
  );
  const found = new Set(tables.map((t) => t.table_name));
  const missing = EXPECTED_TABLES.filter((t) => !found.has(t));
  if (missing.length > 0) throw new Error(`Tables missing after migration: ${missing.join(", ")}`);
  const noRls = tables.filter((t) => !t.rls).map((t) => t.table_name);
  if (noRls.length > 0) throw new Error(`Row level security is off on: ${noRls.join(", ")}`);
  console.log(`  Tables found: ${EXPECTED_TABLES.join(", ")}`);
  outcomes.push({ item: `${found.size} of ${EXPECTED_TABLES.length} tables present, row level security on`, result: "ok" });

  const count = async (sql: string) => Number((await client.query<{ n: string }>(sql)).rows[0].n);
  const settings = await count("select count(*) as n from public.settings");
  const hours = await count("select count(*) as n from public.bookable_hours");
  const { rows: acts } = await client.query<{ id: string }>("select id from public.acts order by sort_order, id");
  const actIds = acts.map((a) => a.id);

  const problems: string[] = [];
  if (settings !== 1) problems.push(`settings has ${settings} rows, expected 1`);
  if (hours !== 7) problems.push(`bookable_hours has ${hours} rows, expected 7`);
  for (const id of ["piano"]) if (!actIds.includes(id)) problems.push(`act "${id}" is missing`);
  if (problems.length > 0) {
    throw new Error(`Seed data check failed: ${problems.join("; ")}. This script does not modify seed data.`);
  }
  outcomes.push({
    item: `Seed data: 1 settings row, 7 bookable_hours rows, acts ${actIds.join(", ")}`,
    result: "ok",
  });
}

runScript(async () => {
  const supabaseUrl = requireEnv("NEXT_PUBLIC_SUPABASE_URL");
  const secretKey = requireEnv("SUPABASE_SECRET_KEY");
  const adminEmails = adminEmailList(requireEnv("ADMIN_EMAIL"));
  if (adminEmails.length === 0 || !adminEmails.every((e) => /^[^@\s]+@[^@\s]+$/.test(e))) {
    throw new Error("ADMIN_EMAIL must be one email address, or several separated by commas.");
  }

  const outcomes: Outcome[] = [];

  console.log("Step 1/4: migrations");
  const client = await connectToDatabase();
  try {
    const migration = await runMigrations(client);
    outcomes.push({
      item: "Table schema_migrations",
      result: migration.createdTrackingTable ? "created" : "already existed",
    });
    for (const f of migration.applied) outcomes.push({ item: `Migration ${f}`, result: "created" });
    for (const f of migration.baselined) outcomes.push({ item: `Migration ${f} (baselined)`, result: "created" });
    for (const f of migration.alreadyApplied) outcomes.push({ item: `Migration ${f}`, result: "already existed" });

    console.log(`Step 2/4: admin user (Supabase project ${describeHost(supabaseUrl)})`);
    const supabase = createClient(supabaseUrl, secretKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    });
    await ensureAdminUsers(supabase, adminEmails, outcomes);

    console.log("Step 3/4: storage bucket");
    await ensureGalleryBucket(supabase, outcomes);

    console.log("Step 4/4: tables and seed data");
    await verifySchemaAndSeed(client, outcomes);
  } finally {
    await client.end();
  }

  const width = Math.max(...outcomes.map((o) => o.item.length));
  console.log("\nSummary");
  for (const o of outcomes) console.log(`  ${o.item.padEnd(width)}  ${o.result}`);
  const changed = outcomes.filter((o) => o.result === "created" || o.result === "updated").length;
  console.log(changed === 0 ? "\nNothing changed: everything already existed." : `\n${changed} item(s) created or updated.`);

  console.log(
    '\nManual step (once): in the Supabase dashboard, Authentication > Sign In / Providers, turn OFF "Allow new users to sign up".',
  );
});

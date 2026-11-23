// /admin/blocks: blocked dates (plan sections 9.3 and 20). Current and
// upcoming blocks, with add, edit and delete. Each block lists the pending and
// accepted bookings inside it, which the block leaves unchanged (edge case 15).
// Blocks are never written to Google Calendar and never shown publicly.
import type { Metadata } from "next";
import { DateTime } from "luxon";
import { Suspense } from "react";
import { BlockEditor, DeleteBlock } from "@/components/admin/block-actions";
import { alertText, card, sectionLabel } from "@/components/admin/ui";
import { blockService } from "@/lib/admin-data";
import { requireAdminPage } from "@/lib/admin-session";
import { adminT } from "@/lib/admin-view";
import { supabaseAvailabilityData } from "@/lib/availability-data";
import type { BlockDetails } from "@/lib/blocks";
import { bookingFormatter } from "@/lib/email-templates";

export const metadata: Metadata = { title: adminT("blocks.title") };

export default function BlocksPage() {
  return (
    <>
      <h1 className="font-display text-3xl">{adminT("blocks.heading")}</h1>
      <p className="mt-3 max-w-3xl text-text-secondary">{adminT("blocks.intro")}</p>
      <Suspense fallback={<p className="mt-6 text-text-secondary">{adminT("common.loading")}</p>}>
        <Blocks />
      </Suspense>
    </>
  );
}

type Formatter = ReturnType<typeof bookingFormatter>;

/** "сабота, 12 јуни 2027 · цели денови", or "сабота, 12 јуни 2027, 10:00 – 14:00". */
function blockLabel(d: BlockDetails, f: Formatter): string {
  const { block, form } = d;
  if (form.wholeDays) {
    const last = block.end.minus({ days: 1 });
    const days = form.fromDate === form.toDate ? f.dateLong(block.start) : `${f.dateLong(block.start)} – ${f.dateLong(last)}`;
    return `${days} · ${adminT("blocks.wholeDaysLabel")}`;
  }
  if (form.fromDate === form.toDate) return `${f.dateLong(block.start)}, ${f.timeRange(block.start, block.end)}`;
  return `${f.dateLong(block.start)} ${f.time(block.start)} – ${f.dateLong(block.end)} ${f.time(block.end)}`;
}

async function Blocks() {
  await requireAdminPage();
  const [items, config] = await Promise.all([blockService().list(), supabaseAvailabilityData.loadConfig()]);
  const zone = config.settings.timezone;
  const f = bookingFormatter("mk", { zone, acts: config.acts });
  const today = DateTime.utc().setZone(zone).toISODate()!;
  const fresh = { fromDate: today, toDate: today, wholeDays: true, startTime: "10:00", endTime: "18:00", note: "" };

  return (
    <>
      <div className="mt-6">
        <BlockEditor initial={fresh} zone={zone} />
      </div>
      <section className="mt-10" aria-labelledby="blocks-current">
        <h2 id="blocks-current" className={sectionLabel}>
          {adminT("blocks.current")}
        </h2>
        {items.length === 0 ? (
          <p className="mt-4 text-text-secondary">{adminT("blocks.none")}</p>
        ) : (
          <ul className="mt-4 space-y-4">
            {items.map((d) => {
              const summary = blockLabel(d, f);
              return (
                <li key={d.block.id} className={`${card} ${d.overlapping.length > 0 ? "border-accent-2" : ""}`} data-testid="block-row" data-id={d.block.id}>
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0">
                      <p className="font-semibold">{summary}</p>
                      {d.block.note && <p className="mt-1 break-words text-text-secondary">{d.block.note}</p>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      <BlockEditor
                        blockId={d.block.id}
                        zone={zone}
                        initial={{
                          fromDate: d.form.fromDate,
                          toDate: d.form.toDate,
                          wholeDays: d.form.wholeDays,
                          startTime: d.form.startTime ?? "10:00",
                          endTime: d.form.endTime ?? "18:00",
                          note: d.block.note ?? "",
                        }}
                      />
                      <DeleteBlock blockId={d.block.id} summary={summary} />
                    </div>
                  </div>
                  {d.overlapping.length > 0 && (
                    <div role="note" className="mt-4" data-testid="block-overlap">
                      <p className={`font-semibold ${alertText}`}>{adminT("blocks.overlapTitle")}</p>
                      <p className="mt-1 text-sm text-text-secondary">{adminT("blocks.overlapIntro")}</p>
                      <ul className="mt-2 list-disc pl-5">
                        {d.overlapping.map((b) => (
                          <li key={b.id} data-code={b.code}>
                            <span className="font-mono">{b.code}</span> · {adminT(`status.${b.status}`)}
                            {b.source === "manual" ? ` (${adminT("common.manual")})` : ""} · {f.dateLong(b.start)}, {f.timeRange(b.start, b.end)} ·{" "}
                            {f.acts(b.actIds)} · {b.eventType} · {b.clientName}
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </>
  );
}

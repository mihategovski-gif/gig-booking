// Browser components ("use client") must not pull server-only code into the
// browser bundle. Following a value import of a lib module that reaches Node's
// built-ins or nodemailer makes Turbopack fail to build the whole page (it did
// for the review page once lib/email.ts started loading nodemailer).
//
// This walks every "use client" file's value imports through lib/ and fails
// when any path reaches a forbidden module. Type-only imports are ignored:
// they leave nothing in the bundle.
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = process.cwd();
const FORBIDDEN = [/^node:/, /^nodemailer$/, /^server-only$/, /^pg$/, /^sharp$/, /^@googleapis\//];

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) return files(full);
    return /\.(ts|tsx)$/.test(name) ? [full] : [];
  });
}

/** The specifiers this file imports or re-exports by value. */
function valueImports(source: string): string[] {
  const out: string[] = [];
  const re = /^\s*(import|export)\s+(?!type\s)([^;]*?)\s+from\s+["']([^"']+)["']|^\s*import\s+["']([^"']+)["']|import\(\s*["']([^"']+)["']\s*\)/gm;
  for (const m of source.matchAll(re)) {
    const spec = m[3] ?? m[4] ?? m[5];
    // "import { type A, type B } from" brings in nothing at run time.
    if (m[2] && /^\{\s*(type\s+\w+\s*(as\s+\w+\s*)?,?\s*)+\}$/.test(m[2].trim())) continue;
    out.push(spec);
  }
  return out;
}

function resolveLocal(spec: string, from: string): string | null {
  const base = spec.startsWith("@/") ? path.join(ROOT, spec.slice(2)) : spec.startsWith(".") ? path.resolve(path.dirname(from), spec) : null;
  if (!base) return null;
  for (const candidate of [base, `${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    try {
      if (statSync(candidate).isFile()) return candidate;
    } catch {
      // try the next one
    }
  }
  return null;
}

/** The first chain of imports from `file` to a forbidden module, or null. */
function forbiddenChain(file: string, seen = new Set<string>()): string[] | null {
  if (seen.has(file)) return null;
  seen.add(file);
  for (const spec of valueImports(readFileSync(file, "utf8"))) {
    if (FORBIDDEN.some((re) => re.test(spec))) return [path.relative(ROOT, file), spec];
    const local = resolveLocal(spec, file);
    // Only lib/ is followed: components and app code are checked as their own files.
    if (!local || !path.relative(ROOT, local).startsWith(`lib${path.sep}`)) continue;
    if (local.endsWith(".json")) continue;
    const rest = forbiddenChain(local, seen);
    if (rest) return [path.relative(ROOT, file), ...rest];
  }
  return null;
}

const clientFiles = [...files(path.join(ROOT, "components")), ...files(path.join(ROOT, "app"))].filter((f) =>
  /^\s*["']use client["']/.test(readFileSync(f, "utf8")),
);

describe("browser components import no server-only code", () => {
  it("finds the browser components", () => {
    expect(clientFiles.length).toBeGreaterThan(10);
  });

  for (const file of clientFiles) {
    it(path.relative(ROOT, file).replaceAll(path.sep, "/"), () => {
      expect(forbiddenChain(file)?.join(" -> ") ?? null).toBeNull();
    });
  }
});

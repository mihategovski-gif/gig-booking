// Shared class names and the JSON request helper for the admin screens.

export const btnPrimary =
  "inline-flex min-h-12 items-center justify-center rounded-button bg-accent px-5 font-semibold text-bg disabled:opacity-60";
export const btnSecondary =
  "inline-flex min-h-12 items-center justify-center rounded-button border border-divider px-5 text-text hover:border-muted disabled:opacity-60";
export const btnDanger =
  "inline-flex min-h-11 items-center justify-center rounded-button border border-accent-2 px-4 text-text hover:bg-accent-2/10 disabled:opacity-60";
export const card = "rounded-card border border-divider bg-surface p-5";
export const input =
  "mt-1 block w-full min-h-11 rounded-button border border-divider bg-bg px-3 py-2 text-text aria-[invalid=true]:border-accent-2";
export const label = "block text-sm text-text-secondary";
/**
 * An error or warning on a card, dialog or page. The secondary accent as text
 * on the surface colour is 4.4:1, below the 4.5:1 the plan asks for, so the
 * accent is a left border and the text keeps the normal colour. Every admin
 * error message uses this (tests/e2e/admin-errors.spec.ts checks each one).
 */
export const alertText = "border-l-4 border-accent-2 pl-3 text-text";
export const sectionLabel = "text-xs font-semibold uppercase tracking-[0.2em] text-accent";

export interface ApiReply {
  status: number;
  body: Record<string, unknown>;
}

/** Sends JSON to an admin route. status 0 means the request did not reach the server. */
export async function sendJson(url: string, method: "POST" | "PUT" | "DELETE", body: unknown): Promise<ApiReply> {
  try {
    const res = await fetch(url, {
      method,
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      cache: "no-store",
    });
    const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    return { status: res.status, body: json };
  } catch {
    return { status: 0, body: {} };
  }
}

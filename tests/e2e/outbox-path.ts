// Where the end-to-end tests' dev server records the emails it would send.
import path from "node:path";

export const OUTBOX_FILE = path.join(process.cwd(), ".playwright", "email-outbox.jsonl");

// `npm run test:e2e:real-email`: the one end-to-end run that sends REAL emails
// (through Resend, to ADMIN_EMAIL). Run it only when you want to see the
// emails in your inbox. Only tests/e2e/real-email.spec.ts runs.
import { e2eConfig } from "./playwright.config";

// Read by the test itself as a second guard (workers load this file too).
process.env.E2E_REAL_EMAIL = "1";

export default e2eConfig(true);

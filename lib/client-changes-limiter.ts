// One per-IP limiter shared by the client's cancel and reschedule routes, so
// together they allow 10 attempts per IP per hour (plan section 24).
import "server-only";
import { CLIENT_CHANGE_RATE_LIMIT } from "./rate-limit";
import { sharedRateLimiter } from "./rate-limit-data";

export const clientActionLimiter = sharedRateLimiter("client_change", CLIENT_CHANGE_RATE_LIMIT);

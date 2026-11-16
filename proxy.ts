import createMiddleware from "next-intl/middleware";
import { routing } from "./i18n/routing";

export default createMiddleware(routing);

export const config = {
  // Public pages only. API routes, the admin area, Next.js internals and
  // files with an extension (favicon.ico, sitemap.xml, images) are skipped.
  matcher: ["/((?!api|admin|_next|_vercel|.*\\..*).*)"],
};

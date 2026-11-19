import { defineRouting } from "next-intl/routing";

export const routing = defineRouting({
  locales: ["mk", "en"],
  defaultLocale: "mk",
  // Every public URL carries its locale: /mk/..., /en/...
  localePrefix: "always",
  // "/" always goes to Macedonian; visitors switch with the MK/EN control.
  localeDetection: false,
  // No NEXT_LOCALE cookie: without detection it would do nothing, and the
  // public pages set no cookies at all (privacy page).
  localeCookie: false,
});

export type Locale = (typeof routing.locales)[number];

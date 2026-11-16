import { defineRouting } from "next-intl/routing";

export const routing = defineRouting({
  locales: ["mk", "en"],
  defaultLocale: "mk",
  // Every public URL carries its locale: /mk/..., /en/...
  localePrefix: "always",
  // "/" always goes to Macedonian; visitors switch with the MK/EN control.
  localeDetection: false,
});

export type Locale = (typeof routing.locales)[number];

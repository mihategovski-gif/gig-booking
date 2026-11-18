"use client";
// Admin texts for client components. A client-side provider, so the server
// never looks up a request locale (the admin area is always Macedonian).
import { NextIntlClientProvider, type AbstractIntlMessages } from "next-intl";
import type { ReactNode } from "react";

export function AdminIntl({ messages, children }: { messages: AbstractIntlMessages; children: ReactNode }) {
  return (
    <NextIntlClientProvider locale="mk" messages={messages} timeZone="Europe/Skopje">
      {children}
    </NextIntlClientProvider>
  );
}

// Settings and acts for the public pages (home, footer, status and privacy
// pages), read once per request and shared by every component that needs them.
import "server-only";
import { cache } from "react";
import { supabaseAvailabilityData } from "./availability-data";

export const loadSiteConfig = cache(() => supabaseAvailabilityData.loadConfig());

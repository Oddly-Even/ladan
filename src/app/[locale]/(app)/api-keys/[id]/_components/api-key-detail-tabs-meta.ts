/**
 * Tab identifiers for the grant detail page. Kept in a plain (non-"use client")
 * module so the Server Component page can import the runtime array to validate
 * `?tab=`. Importing a runtime value from the `"use client"` tabs component
 * would yield a client-reference proxy, not the array.
 */
export const API_KEY_DETAIL_TABS = [
  "connect",
  "access",
  "quality",
  "economy",
  "tools",
  "sessions",
  "settings",
] as const;
export type ApiKeyDetailTab = (typeof API_KEY_DETAIL_TABS)[number];

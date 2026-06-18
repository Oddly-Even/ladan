/**
 * Tab identifiers for the web-source detail page. Kept in a plain (non-"use
 * client") module so the Server Component page can import the runtime array to
 * validate `?tab=`. Importing a runtime value from the `"use client"` tabs
 * component would yield a client-reference proxy, not the array.
 */
export const SOURCE_DETAIL_TABS = ["overview", "pages", "settings"] as const;
export type SourceDetailTab = (typeof SOURCE_DETAIL_TABS)[number];

export function parseSourceDetailTab(value: string | undefined): SourceDetailTab {
  return (SOURCE_DETAIL_TABS as readonly string[]).includes(value ?? "")
    ? (value as SourceDetailTab)
    : "overview";
}

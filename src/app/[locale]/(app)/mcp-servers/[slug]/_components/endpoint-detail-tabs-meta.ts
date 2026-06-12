/**
 * Tab identifiers for the endpoint detail page. Kept in a plain (non-"use
 * client") module so the Server Component page can import the runtime array to
 * validate `?tab=`. Importing a runtime value from the `"use client"` tabs
 * component would yield a client-reference proxy, not the array.
 */
export const ENDPOINT_DETAIL_TABS = ["connect", "configuration", "tools", "usage"] as const;
export type EndpointDetailTab = (typeof ENDPOINT_DETAIL_TABS)[number];

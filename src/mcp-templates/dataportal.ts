/**
 * "Sveriges dataportal" template.
 *
 * Materializes live-lookup tools against the national data portal's open
 * EntryStore registry: `search_dataportal` (free-text + the portal's full
 * filter set with facet counts and pagination), `get_dataportal_dataset` (one
 * entry's DCAT metadata as JSON — structured distributions plus every RDF
 * property), and `find_dataportal_organisations` (publisher-name autocomplete
 * resolving to the URIs the publishers filter takes).
 *
 * No collections — the registry is external and public, queried per call.
 * The optional publisher org number pins every search to one organisation,
 * for a server that should only surface the operator's own kommun.
 */
import { defineMcpTemplate } from "@/lib/mcp/templates";

export default defineMcpTemplate({
  id: "dataportal",
  name: "Sveriges dataportal",
  description:
    "Search Sweden's national data portal (dataportal.se) live: find datasets, APIs, and dataset series with the portal's full filter set, look up publisher organisations, and fetch one entry's full DCAT metadata.",
  tags: [{ key: "dataportal", label: "Sveriges dataportal", kind: "system" }],
  parameters: {
    publisherOrgNumber: {
      type: "string",
      label: "Publisher organisation number",
      description:
        "Optional 10-digit Swedish organisation number (no hyphen). When set, every search is pinned to this publisher.",
      required: false,
      pattern: "^\\d{10}$",
    },
  },
  materialize(params) {
    const orgNumber =
      typeof params.publisherOrgNumber === "string" ? params.publisherOrgNumber.trim() : "";
    const publisherUri = orgNumber ? `http://dataportal.se/organisation/SE${orgNumber}` : undefined;
    return [
      {
        kind: "search_dataportal",
        ...(publisherUri ? { publisherUri } : {}),
      },
      {
        kind: "get_dataportal_dataset",
      },
      // A pinned server searches one publisher only — organisation lookup
      // would suggest filters the pin overrides.
      ...(publisherUri ? [] : [{ kind: "find_dataportal_organisations" as const }]),
      // Always-on disambiguation primitive.
      { kind: "ask_user", descriptionOverride: { enabled: true, helperGeneration: true } },
    ];
  },
});

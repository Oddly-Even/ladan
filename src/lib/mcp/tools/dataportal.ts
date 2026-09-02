/**
 * `search_dataportal` / `get_dataportal_dataset` / `find_dataportal_organisations`
 * tool kinds — live queries against Sveriges dataportal's EntryStore registry
 * (or any EntryStore base URL). Like the openwebui ops, these hit an external
 * system at request time, not Ladan's DB: the registry is public,
 * unauthenticated, and read-only, and the calls are metadata lookups (never
 * content serving).
 *
 * `search_dataportal` exposes the portal's full filter set with facet counts
 * and offset pagination; `get_dataportal_dataset` fetches one dataset's DCAT
 * export and returns the structured metadata (distributions with download/API
 * URLs) plus every RDF property on the entry as JSON;
 * `find_dataportal_organisations` resolves publisher names to the URIs the
 * search filter takes (the MCP equivalent of the browser's organisation
 * autocomplete).
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import { loadAppBundle, MCP_APP_MIME_TYPE } from "@/lib/mcp/apps/bundle";
import { DATAPORTAL_BROWSER_APP_CSS } from "@/lib/mcp/apps/host-css";
import {
  DATAPORTAL_MAX_LIMIT,
  dataportalBaseUrl,
  fetchDatasetDetails,
  resolveOrganisationNames,
  searchDatasets,
  type DataportalProperty,
} from "@/lib/dcat/registry/client";
import {
  ACCESS_RIGHT_IRIS,
  DATAPORTAL_RESOURCE_TYPES,
  RESOURCE_TYPE_IRIS,
  dataportalDetailUrl,
  type DataportalFacetKey,
  type DataportalFacetValue,
  type DataportalResourceType,
} from "@/lib/dcat/registry/types";

export const SEARCH_DATAPORTAL_KIND = "search_dataportal";
export const GET_DATAPORTAL_DATASET_KIND = "get_dataportal_dataset";
export const FIND_DATAPORTAL_ORGANISATIONS_KIND = "find_dataportal_organisations";

// External registry lookups: read-only and non-destructive, but open-world —
// the result set is someone else's living catalog.
const ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

export const SearchDataportalConfigSchema = z.object({
  baseUrl: z.string().url().optional(),
  /** Pins every search to one publisher (e.g. the operator's own kommun). */
  publisherUri: z.string().url().optional(),
});
export type SearchDataportalConfig = z.infer<typeof SearchDataportalConfigSchema>;

export const GetDataportalDatasetConfigSchema = z.object({
  baseUrl: z.string().url().optional(),
});
export type GetDataportalDatasetConfig = z.infer<typeof GetDataportalDatasetConfigSchema>;

export const FindDataportalOrganisationsConfigSchema = z.object({
  baseUrl: z.string().url().optional(),
});
export type FindDataportalOrganisationsConfig = z.infer<
  typeof FindDataportalOrganisationsConfigSchema
>;

const SEARCH_DESCRIPTION =
  "Search Sveriges dataportal (dataportal.se), Sweden's national open-data portal, for datasets, APIs (data services), and dataset series. Supports the portal's full filter set: publisher, publisher type, theme, format, license, update frequency, HVD category, access rights, national basic data, specification conformance, APIs-only, series-only, and series membership. Multiple values within one filter OR together; different filters AND. Returns {total, offset, limit, has_more, results}; paginate with limit/offset. Each hit carries context_id and entry_id for get_dataportal_dataset. With include_facets, a `facets` object is added — use it to discover what filter values exist before filtering.";

const GET_DESCRIPTION =
  "Fetch one dataset, API, or dataset series from Sveriges dataportal by the context_id and entry_id returned by search_dataportal. Returns the full metadata as JSON: structured distributions with download/API URLs and API documentation links, plus every RDF property on the entry (title, description, publisher, contact point, spatial/temporal coverage, ...).";

const FIND_ORGANISATIONS_DESCRIPTION =
  "Look up publisher organisations on Sveriges dataportal by name fragment or organisation number (autocomplete). Returns each organisation's name, publisher URI, 10-digit organisation number, and published dataset/API count. Use the uri or org_number with search_dataportal's publishers filter. Omit the query to list every publisher, ordered by dataset count.";

const SEARCH_RESPONSE_CAP_BYTES = 32_768;
const DETAIL_RESPONSE_CAP_BYTES = 24_576;
/** Per-facet value cap; `total_values` keeps the truncation visible. */
const FACET_VALUE_CAP = 20;

const EU_THEME_PREFIX = "http://publications.europa.eu/resource/authority/data-theme/";
const EU_FREQUENCY_PREFIX = "http://publications.europa.eu/resource/authority/frequency/";
const ADMS_PUBLISHER_TYPE_PREFIX = "http://purl.org/adms/publishertype/";
const EU_HVD_PREFIX = "http://data.europa.eu/bna/";
const ORGANISATION_URI_PREFIX = "http://dataportal.se/organisation/SE";
const ORGANISATION_URI_RE = /^https?:\/\/dataportal\.se\/organisation\/SE(\d{10})$/;

/** Friendly handles for the EU HVD-category IRIs, which are opaque hashes. */
const HVD_CATEGORY_BY_CODE: Record<string, string> = {
  geospatial: "http://data.europa.eu/bna/c_164e0bf5",
  statistics: "http://data.europa.eu/bna/c_a9135398",
  meteorological: "http://data.europa.eu/bna/c_ac64a52d",
  mobility: "http://data.europa.eu/bna/c_b79e35eb",
  companies: "http://data.europa.eu/bna/c_dd313021",
  earth_observation: "http://data.europa.eu/bna/c_e1da4e07",
};

const ACCESS_RIGHT_BY_CODE = {
  public: ACCESS_RIGHT_IRIS.public,
  non_public: ACCESS_RIGHT_IRIS.nonPublic,
  restricted: ACCESS_RIGHT_IRIS.restricted,
} as const;

/** A full IRI passes through; anything else is a code under `prefix`. */
function expandIri(value: string, prefix: string, byCode?: Record<string, string>): string {
  const fromCode = byCode?.[value];
  if (fromCode) return fromCode;
  return /^https?:\/\//.test(value) ? value : prefix + value;
}

function expandPublisher(value: string): string {
  return /^\d{10}$/.test(value) ? ORGANISATION_URI_PREFIX + value : value;
}

const searchInputSchema = {
  query: z
    .string()
    .max(200)
    .optional()
    .describe("Free-text search over titles, descriptions, and keywords. Omit to list everything."),
  resource_types: z
    .array(z.enum(DATAPORTAL_RESOURCE_TYPES))
    .optional()
    .describe("Restrict to dataset / data_service / dataset_series. Default: all three."),
  publishers: z
    .array(z.string().max(500))
    .max(20)
    .optional()
    .describe(
      "Publishers: 10-digit Swedish organisation numbers (no hyphen, e.g. 2120002411 for Sundsvalls kommun) and/or publisher URIs from find_dataportal_organisations or the publisher facet.",
    ),
  publisher_types: z
    .array(z.string().max(500))
    .max(10)
    .optional()
    .describe(
      "Publisher types: NationalAuthority, RegionalAuthority, LocalAuthority (kommun), Academia-ScientificOrganisation, NonGovernmentalOrganisation, NonProfitOrganisation, Company — or full adms publishertype IRIs.",
    ),
  themes: z
    .array(z.string().max(500))
    .max(20)
    .optional()
    .describe(
      "EU data-theme codes: AGRI, ECON, EDUC, ENER, ENVI, GOVE, HEAL, INTR, JUST, REGI, SOCI, TECH, TRAN — or full data-theme IRIs.",
    ),
  formats: z
    .array(z.string().max(200))
    .max(20)
    .optional()
    .describe('Distribution formats, e.g. "text/csv" or "application/json".'),
  licenses: z
    .array(z.string().url().max(500))
    .max(20)
    .optional()
    .describe(
      'License IRIs, e.g. "http://creativecommons.org/publicdomain/zero/1.0/" (CC0). Discover values via the license facet.',
    ),
  frequencies: z
    .array(z.string().max(500))
    .max(20)
    .optional()
    .describe(
      "Update frequencies, EU frequency codes: ANNUAL, ANNUAL_2, BIWEEKLY, CONT, DAILY, IRREG, MONTHLY, NEVER, OTHER, QUARTERLY, UNKNOWN, UPDATE_CONT, WEEKLY — or full frequency IRIs.",
    ),
  hvd_categories: z
    .array(z.string().max(500))
    .max(10)
    .optional()
    .describe(
      "EU high-value-dataset categories: geospatial, statistics, meteorological, mobility, companies, earth_observation — or full data.europa.eu/bna IRIs.",
    ),
  access_rights: z
    .array(z.enum(["public", "non_public", "restricted"]))
    .optional()
    .describe("Access-rights filter. public = open data; non_public and restricted are protected."),
  national_basic_data: z
    .boolean()
    .optional()
    .describe('Only Swedish national basic data ("nationella grunddata").'),
  conforms_to_spec: z
    .boolean()
    .optional()
    .describe("Only entries declaring conformance to a specification (dcterms:conformsTo)."),
  apis_only: z
    .boolean()
    .optional()
    .describe("Only APIs: standalone data services plus datasets served by one."),
  series_only: z.boolean().optional().describe("Only dataset series."),
  in_series: z
    .string()
    .url()
    .max(500)
    .optional()
    .describe("List the member datasets of one series, by the series hit's resource_uri."),
  sort: z
    .enum(["relevance", "modified_desc", "modified_asc"])
    .default("relevance")
    .describe(
      "Sort order: relevance (default), or by the portal entry's last-modified time (modified_desc / modified_asc).",
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(DATAPORTAL_MAX_LIMIT)
    .default(10)
    .describe(`Hits to return (1-${DATAPORTAL_MAX_LIMIT}, default 10).`),
  offset: z.number().int().min(0).max(10_000).default(0).describe("Hits to skip, for pagination."),
  include_facets: z
    .boolean()
    .default(false)
    .describe(
      "Adds `facets`: for each dimension (publisher, publisher_type, theme, format, license, frequency, hvd_category, access_rights), {values: [{value, label?, count}], total_values}. `count` is the hit count under the current filters; `value` is the exact string the matching plural filter input accepts (e.g. facets.theme values go into `themes`); publisher and hvd_category values carry a human-readable `label`. Only the top values are listed — total_values is the full count; use find_dataportal_organisations to search beyond the publisher facet's cap. A dimension you filtered on still lists its alternatives, so facets work for narrowing AND switching filters.",
    ),
};

const getInputSchema = {
  context_id: z
    .string()
    .regex(/^\d+$/)
    .describe("EntryStore context id from a search_dataportal hit."),
  entry_id: z.string().regex(/^\d+$/).describe("EntryStore entry id from a search_dataportal hit."),
};

const findOrganisationsInputSchema = {
  query: z
    .string()
    .max(100)
    .optional()
    .describe(
      'Name fragment (case-insensitive, e.g. "sundsvall") or 10-digit organisation number. Omit to list all publishers.',
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(20)
    .describe("Organisations to return (1-100, default 20)."),
  offset: z.number().int().min(0).default(0).describe("Organisations to skip, for pagination."),
};

export type BuildDataportalToolArgs<C> = {
  toolName: string;
  config: C;
  title?: string;
  description?: string;
  /**
   * Opt-in (`resultUi` runtime policy): attach the interactive dataportal
   * browser MCP App to `search_dataportal`. Only the `_meta.ui.resourceUri`
   * advertisement and the `ui://` resource are gated — text and
   * `structuredContent` are emitted regardless.
   */
  resultUi?: boolean;
};

export const DATAPORTAL_BROWSER_RESOURCE_URI = "ui://knowledge/dataportal_results";

/** The self-contained HTML the `ui://` resource serves (bundle inlined). */
export function dataportalBrowserAppHtml(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Dataportal</title>
    <style>${DATAPORTAL_BROWSER_APP_CSS}</style>
  </head>
  <body>
    <main id="dataportal" data-mcp-app="knowledge/dataportal_results">
      <p class="dp__waiting">…</p>
    </main>
    <script>${loadAppBundle("dataportal-browser")}</script>
  </body>
</html>
`;
}

function registerDataportalBrowserApp(server: McpServer): void {
  try {
    registerAppResource(
      server,
      "dataportal-browser",
      DATAPORTAL_BROWSER_RESOURCE_URI,
      {
        title: "Dataportal results",
        description: "Interactive faceted browser for search_dataportal hits.",
      },
      (uri) => ({
        contents: [
          { uri: uri.href, mimeType: MCP_APP_MIME_TYPE, text: dataportalBrowserAppHtml() },
        ],
      }),
    );
  } catch {
    // Already registered on this server — identical content, ignore.
  }
}

/**
 * Wire output of `search_dataportal` (success paths). Results and facets stay
 * loosely typed: the payload mirrors the portal's living catalog and is capped
 * to the same set as the text channel. `tool_name` and `applied` exist for the
 * browser app's re-invocations (facet clicks, pagination) — data lives
 * upstream at dataportal.se, so unlike the tabular grid the widget must call
 * back for a new page.
 */
export const SearchDataportalOutputSchema = z.object({
  tool_name: z.string(),
  total: z.number(),
  offset: z.number(),
  limit: z.number(),
  has_more: z.boolean(),
  results: z.array(z.record(z.string(), z.unknown())),
  facets: z.record(z.string(), z.unknown()).optional(),
  applied: z.record(z.string(), z.unknown()),
});

/** Snake_case facet keys on the wire, aligned with the filter input names. */
const FACET_KEY_OUT: Record<DataportalFacetKey, string> = {
  publisherType: "publisher_type",
  publisher: "publisher",
  theme: "theme",
  format: "format",
  license: "license",
  accrualPeriodicity: "frequency",
  hvdCategory: "hvd_category",
  accessRights: "access_rights",
};

const HVD_CODE_BY_IRI = Object.fromEntries(
  Object.entries(HVD_CATEGORY_BY_CODE).map(([code, iri]) => [iri, code]),
);
const ACCESS_CODE_BY_IRI = Object.fromEntries(
  Object.entries(ACCESS_RIGHT_BY_CODE).map(([code, iri]) => [iri, code]),
);

type FacetOut = {
  values: Array<{ value: string; label?: string; count: number }>;
  total_values: number;
};

/**
 * Every facet `value` round-trips into the same-named filter input:
 * access-right IRIs map back to the input's enum codes, and the opaque HVD
 * IRIs get their friendly code as `label`. Publisher URIs are labeled with
 * the resolved organisation name.
 */
function buildFacetsOut(
  facets: Partial<Record<DataportalFacetKey, DataportalFacetValue[]>>,
  publisherNames: Record<string, string>,
): Record<string, FacetOut> {
  const out: Record<string, FacetOut> = {};
  for (const [key, values] of Object.entries(facets) as Array<
    [DataportalFacetKey, DataportalFacetValue[]]
  >) {
    out[FACET_KEY_OUT[key]] = {
      values: values.slice(0, FACET_VALUE_CAP).map((v) => {
        const label =
          key === "publisher"
            ? publisherNames[v.value]
            : key === "hvdCategory"
              ? HVD_CODE_BY_IRI[v.value]
              : undefined;
        const value = key === "accessRights" ? (ACCESS_CODE_BY_IRI[v.value] ?? v.value) : v.value;
        return { value, ...(label ? { label } : {}), count: v.count };
      }),
      total_values: values.length,
    };
  }
  return out;
}

export function buildSearchDataportalTool(
  args: BuildDataportalToolArgs<SearchDataportalConfig>,
): ToolDefinition {
  const title = args.title ?? args.toolName;
  const description = args.description ?? SEARCH_DESCRIPTION;
  return {
    name: args.toolName,
    title,
    description,
    inputSchema: searchInputSchema,
    outputSchema: SearchDataportalOutputSchema,
    annotations: ANNOTATIONS,
    register(server: McpServer) {
      if (args.resultUi) registerDataportalBrowserApp(server);
      server.registerTool(
        args.toolName,
        {
          title,
          description,
          inputSchema: searchInputSchema,
          outputSchema: SearchDataportalOutputSchema.shape,
          annotations: ANNOTATIONS,
          ...(args.resultUi
            ? { _meta: { ui: { resourceUri: DATAPORTAL_BROWSER_RESOURCE_URI } } }
            : {}),
        },
        async (input) => {
          const baseUrl = args.config.baseUrl ?? dataportalBaseUrl();
          const publisherUris = args.config.publisherUri
            ? [args.config.publisherUri]
            : input.publishers?.map(expandPublisher);
          const result = await searchDatasets({
            baseUrl,
            filters: {
              freeText: input.query,
              resourceTypes: input.resource_types,
              publisherUris,
              publisherTypeUris: input.publisher_types?.map((v) =>
                expandIri(v, ADMS_PUBLISHER_TYPE_PREFIX),
              ),
              themeUris: input.themes?.map((v) => expandIri(v, EU_THEME_PREFIX)),
              formats: input.formats,
              licenseUris: input.licenses,
              accrualPeriodicityUris: input.frequencies?.map((v) =>
                expandIri(v, EU_FREQUENCY_PREFIX),
              ),
              hvdCategoryUris: input.hvd_categories?.map((v) =>
                expandIri(v, EU_HVD_PREFIX, HVD_CATEGORY_BY_CODE),
              ),
              accessRightsUris: input.access_rights?.map((v) => ACCESS_RIGHT_BY_CODE[v]),
              nationalBasicData: input.national_basic_data,
              conformsToSpec: input.conforms_to_spec,
              apisOnly: input.apis_only,
              seriesOnly: input.series_only,
              inSeriesUri: input.in_series,
            },
            sort: input.sort,
            limit: input.limit,
            offset: input.offset,
            withFacets: input.include_facets,
          });
          const nameUris = [
            ...new Set([
              ...result.hits.map((h) => h.publisherUri).filter((u): u is string => !!u),
              ...(input.include_facets
                ? (result.facets.publisher ?? []).slice(0, FACET_VALUE_CAP).map((v) => v.value)
                : []),
            ]),
          ];
          const names = await resolveOrganisationNames(baseUrl, nameUris).catch(
            () => ({}) as Record<string, string>,
          );
          const hits = result.hits.map((h) => ({
            title: h.title,
            description: h.description,
            publisher: h.publisherUri ? (names[h.publisherUri] ?? h.publisherUri) : null,
            publisher_uri: h.publisherUri,
            issued: h.issued,
            modified: h.modified,
            entry_created: h.entryCreated,
            entry_modified: h.entryModified,
            keywords: h.keywords,
            themes: h.themes,
            license: h.licenseUri,
            access_rights: h.accessRightsUri,
            api_documentation: h.conformsTo,
            landing_page: h.landingPage,
            endpoint_url: h.endpointUrl,
            served_by_data_service: h.servedByDataService,
            distribution_count: h.distributionCount,
            formats: h.formats,
            resource_types: h.resourceTypes,
            resource_uri: h.resourceUri,
            context_id: h.contextId,
            entry_id: h.entryId,
            dataportal_url: dataportalDetailUrl(h.resourceTypes, h.contextId, h.entryId),
          }));
          const facets = input.include_facets ? buildFacetsOut(result.facets, names) : undefined;
          const capped = capSearchJson(
            { total: result.total, offset: result.offset, limit: result.limit, facets },
            hits,
          );
          // The filter inputs the widget needs to reproduce (and modify) this
          // search on a re-invocation. Defaults and pagination stay out.
          const applied = Object.fromEntries(
            (
              [
                "query",
                "resource_types",
                "publishers",
                "publisher_types",
                "themes",
                "formats",
                "licenses",
                "frequencies",
                "hvd_categories",
                "access_rights",
                "national_basic_data",
                "conforms_to_spec",
                "apis_only",
                "series_only",
                "in_series",
              ] as const
            )
              .filter((key) => input[key] !== undefined)
              .map((key) => [key, input[key]]),
          );
          return {
            content: [{ type: "text", text: capped.text }],
            structuredContent: {
              tool_name: args.toolName,
              ...capped.payload,
              applied,
            },
          };
        },
      );
    },
  };
}

type CappedSearchPayload = {
  total: number;
  offset: number;
  limit: number;
  has_more: boolean;
  results: unknown[];
  facets?: Record<string, FacetOut>;
};

/** Both channels render from the SAME capped hit set (house two-channel rule). */
function capSearchJson(
  base: { total: number; offset: number; limit: number; facets?: Record<string, FacetOut> },
  hits: unknown[],
): { text: string; payload: CappedSearchPayload } {
  const working = [...hits];
  for (;;) {
    const payload: CappedSearchPayload = {
      total: base.total,
      offset: base.offset,
      limit: base.limit,
      has_more: base.offset + working.length < base.total,
      results: working,
      ...(base.facets ? { facets: base.facets } : {}),
    };
    const candidate = JSON.stringify(payload);
    if (Buffer.byteLength(candidate, "utf8") <= SEARCH_RESPONSE_CAP_BYTES || working.length === 0) {
      return { text: candidate, payload };
    }
    working.pop();
  }
}

function resourceTypesFromIris(typeIris: readonly string[]): DataportalResourceType[] {
  return (Object.entries(RESOURCE_TYPE_IRIS) as Array<[DataportalResourceType, string]>)
    .filter(
      ([, iri]) =>
        typeIris.includes(iri) ||
        (iri === RESOURCE_TYPE_IRIS.data_service &&
          typeIris.includes("http://www.w3.org/ns/dcat#DataService")),
    )
    .map(([key]) => key);
}

type DetailPayload = {
  resource_uri: string;
  context_id: string;
  entry_id: string;
  dataportal_url: string;
  metadata: { distributions: unknown[] } & Record<string, unknown>;
  properties: DataportalProperty[];
};

/** Trim to the cap: drop properties, then distributions. */
function capDetailJson(payload: DetailPayload): string {
  const properties = [...payload.properties];
  const distributions = [...payload.metadata.distributions];
  for (;;) {
    const candidate = JSON.stringify({
      ...payload,
      metadata: { ...payload.metadata, distributions },
      properties,
    });
    if (Buffer.byteLength(candidate, "utf8") <= DETAIL_RESPONSE_CAP_BYTES) return candidate;
    if (properties.length > 0) properties.pop();
    else if (distributions.length > 0) distributions.pop();
    else return candidate;
  }
}

export function buildGetDataportalDatasetTool(
  args: BuildDataportalToolArgs<GetDataportalDatasetConfig>,
): ToolDefinition {
  const title = args.title ?? args.toolName;
  const description = args.description ?? GET_DESCRIPTION;
  return {
    name: args.toolName,
    title,
    description,
    inputSchema: getInputSchema,
    annotations: ANNOTATIONS,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { title, description, inputSchema: getInputSchema, annotations: ANNOTATIONS },
        async ({ context_id, entry_id }) => {
          const baseUrl = args.config.baseUrl ?? dataportalBaseUrl();
          let details;
          try {
            details = await fetchDatasetDetails(baseUrl, context_id, entry_id);
          } catch (err) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: err instanceof Error ? err.message : "Fetch failed",
                },
              ],
              isError: true,
            };
          }
          if (!details) {
            return {
              content: [
                {
                  type: "text" as const,
                  text: "No dataset, data service, or series in the entry.",
                },
              ],
              isError: true,
            };
          }
          const text = capDetailJson({
            resource_uri: details.metadata.entityIri,
            context_id,
            entry_id,
            dataportal_url: dataportalDetailUrl(
              resourceTypesFromIris(details.metadata.types),
              context_id,
              entry_id,
            ),
            metadata: details.metadata,
            properties: details.properties,
          });
          return { content: [{ type: "text" as const, text }] };
        },
      );
    },
  };
}

export function buildFindDataportalOrganisationsTool(
  args: BuildDataportalToolArgs<FindDataportalOrganisationsConfig>,
): ToolDefinition {
  const title = args.title ?? args.toolName;
  const description = args.description ?? FIND_ORGANISATIONS_DESCRIPTION;
  return {
    name: args.toolName,
    title,
    description,
    inputSchema: findOrganisationsInputSchema,
    annotations: ANNOTATIONS,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        {
          title,
          description,
          inputSchema: findOrganisationsInputSchema,
          annotations: ANNOTATIONS,
        },
        async ({ query, limit, offset }) => {
          const baseUrl = args.config.baseUrl ?? dataportalBaseUrl();
          // The publisher facet of an unfiltered search IS the organisation
          // list (count-ordered by Solr) — same source as the browser UI.
          const result = await searchDatasets({ baseUrl, limit: 1, withFacets: true });
          const facet = result.facets.publisher ?? [];
          const names = await resolveOrganisationNames(
            baseUrl,
            facet.map((v) => v.value),
          ).catch(() => ({}) as Record<string, string>);
          const organisations = facet.map((v) => ({
            name: names[v.value] ?? null,
            uri: v.value,
            org_number: ORGANISATION_URI_RE.exec(v.value)?.[1] ?? null,
            dataset_count: v.count,
          }));
          const q = query?.trim().toLowerCase();
          const filtered = q
            ? organisations.filter(
                (o) =>
                  o.name?.toLowerCase().includes(q) ||
                  o.org_number?.includes(q) ||
                  o.uri.toLowerCase().includes(q),
              )
            : organisations;
          const page = filtered.slice(offset, offset + limit);
          const text = JSON.stringify({
            total: filtered.length,
            offset,
            limit,
            has_more: offset + page.length < filtered.length,
            results: page,
          });
          return { content: [{ type: "text" as const, text }] };
        },
      );
    },
  };
}

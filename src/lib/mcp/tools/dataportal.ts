/**
 * `search_dataportal` / `get_dataportal_dataset` tool kinds — live queries
 * against Sveriges dataportal's EntryStore registry (or any EntryStore base
 * URL). Like the openwebui ops, these hit an external system at request time,
 * not Ladan's DB: the registry is public, unauthenticated, and read-only, and
 * the calls are metadata lookups (never content serving).
 *
 * `search_dataportal` returns structured hits; `get_dataportal_dataset`
 * fetches one dataset's DCAT export and renders the same markdown a harvested
 * dataset gets (`src/lib/dcat/consumer/render.ts`), so distributions, API
 * roots, and API-documentation links come through.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import {
  dataportalBaseUrl,
  fetchDatasetDetails,
  resolveOrganisationNames,
  searchDatasets,
} from "@/lib/dcat/registry/client";
import { DATAPORTAL_RESOURCE_TYPES, dataportalDetailUrl } from "@/lib/dcat/registry/types";

export const SEARCH_DATAPORTAL_KIND = "search_dataportal";
export const GET_DATAPORTAL_DATASET_KIND = "get_dataportal_dataset";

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

const SEARCH_DESCRIPTION =
  "Search Sveriges dataportal (dataportal.se), Sweden's national open-data portal, for datasets, APIs (data services), and dataset series. Returns structured hits with title, description, publisher, formats, and ids usable with get_dataportal_dataset.";

const GET_DESCRIPTION =
  "Fetch one dataset, API, or dataset series from Sveriges dataportal by the context_id and entry_id returned by search_dataportal. Returns the full metadata as markdown: description, publisher, distributions with download/API URLs, and API documentation links.";

const RESPONSE_CAP_BYTES = 16_384;

const searchInputSchema = {
  query: z
    .string()
    .max(200)
    .optional()
    .describe("Free-text search over titles, descriptions, and keywords. Omit to list everything."),
  publisher_org_number: z
    .string()
    .regex(/^\d{10}$/)
    .optional()
    .describe(
      "Swedish organisation number (10 digits, no hyphen) filtering to one publisher, e.g. 2120002411 for Sundsvalls kommun.",
    ),
  resource_types: z
    .array(z.enum(DATAPORTAL_RESOURCE_TYPES))
    .optional()
    .describe("Restrict to dataset / data_service / dataset_series. Default: all three."),
  format: z
    .string()
    .max(100)
    .optional()
    .describe('Filter on distribution format, e.g. "text/csv" or "application/json".'),
  sort: z
    .enum(["relevance", "modified_desc", "modified_asc"])
    .default("relevance")
    .describe(
      "Sort order: relevance (default), or by the portal entry's last-modified time (modified_desc / modified_asc).",
    ),
  limit: z.number().int().min(1).max(50).default(10).describe("Hits to return (1-50, default 10)."),
};

const getInputSchema = {
  context_id: z
    .string()
    .regex(/^\d+$/)
    .describe("EntryStore context id from a search_dataportal hit."),
  entry_id: z.string().regex(/^\d+$/).describe("EntryStore entry id from a search_dataportal hit."),
};

export type BuildDataportalToolArgs<C> = {
  toolName: string;
  config: C;
  title?: string;
  description?: string;
};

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
    annotations: ANNOTATIONS,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { title, description, inputSchema: searchInputSchema, annotations: ANNOTATIONS },
        async ({ query, publisher_org_number, resource_types, format, sort, limit }) => {
          const baseUrl = args.config.baseUrl ?? dataportalBaseUrl();
          const publisherUri =
            args.config.publisherUri ??
            (publisher_org_number
              ? `http://dataportal.se/organisation/SE${publisher_org_number}`
              : undefined);
          const result = await searchDatasets({
            baseUrl,
            filters: {
              freeText: query,
              publisherUris: publisherUri ? [publisherUri] : undefined,
              resourceTypes: resource_types,
              formats: format ? [format] : undefined,
            },
            sort,
            limit,
          });
          const publisherUris = [
            ...new Set(result.hits.map((h) => h.publisherUri).filter((u): u is string => !!u)),
          ];
          const names = await resolveOrganisationNames(baseUrl, publisherUris).catch(
            () => ({}) as Record<string, string>,
          );
          const hits = result.hits.map((h) => ({
            title: h.title,
            description: h.description,
            publisher: h.publisherUri ? (names[h.publisherUri] ?? h.publisherUri) : null,
            issued: h.issued,
            modified: h.modified ?? h.entryModified,
            keywords: h.keywords,
            themes: h.themes,
            license: h.licenseUri,
            access_rights: h.accessRightsUri,
            api_documentation: h.conformsTo,
            landing_page: h.landingPage,
            endpoint_url: h.endpointUrl ?? h.servedByDataService,
            distribution_count: h.distributionCount,
            formats: h.formats,
            resource_types: h.resourceTypes,
            resource_uri: h.resourceUri,
            context_id: h.contextId,
            entry_id: h.entryId,
            dataportal_url: dataportalDetailUrl(h.resourceTypes, h.contextId, h.entryId),
          }));
          const text = capJson(result.total, hits);
          return { content: [{ type: "text", text }] };
        },
      );
    },
  };
}

function capJson(total: number, hits: unknown[]): string {
  const working = [...hits];
  for (;;) {
    const candidate = JSON.stringify({ total, results: working });
    if (Buffer.byteLength(candidate, "utf8") <= RESPONSE_CAP_BYTES || working.length === 0) {
      return candidate;
    }
    working.pop();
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
          const text =
            Buffer.byteLength(details.markdown, "utf8") <= RESPONSE_CAP_BYTES
              ? details.markdown
              : details.markdown.slice(0, RESPONSE_CAP_BYTES);
          return { content: [{ type: "text" as const, text }] };
        },
      );
    },
  };
}

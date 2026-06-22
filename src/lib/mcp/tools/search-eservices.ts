/**
 * `search_eservices` tool kind — semantic search over a Collection of
 * Open ePlatform e-services that returns structured records per hit
 * (name, description, category, login flag, service URL) rather than free
 * text. The shape is meant for an LLM that needs enough metadata to decide
 * whether to surface a service to the user, and to render a click-through
 * link without inventing URLs.
 *
 * One Collection per tool — multi-Collection support would force us to
 * merge ranked lists across embedding models, which we don't do for
 * `search_knowledge` either.
 *
 * Refuses to return rows for pages whose metadata doesn't carry
 * `provider: "open_eplatform"`. A Collection that mixes Open ePlatform
 * crawls with generic web crawls would otherwise emit half-empty records;
 * we surface the misconfiguration to the operator instead.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { kNNOverCollections, type RawSearchHit, type SearchDeps } from "@/lib/mcp/search-service";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { AuthorityTier } from "@/lib/authority/tiers";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import {
  OPEN_EPLATFORM_PROVIDER,
  OpenEplatformPageMetadataSchema,
  isOpenEplatformMetadata,
} from "@oddly-even/kravla";

export const SEARCH_ESERVICES_KIND = "search_eservices";

// Pure search tool: read-only, non-destructive. Without this the read-only-only
// filter (e.g. the public completion-endpoint runner) drops it.
const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export const SearchEservicesConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
});
export type SearchEservicesConfig = z.infer<typeof SearchEservicesConfigSchema>;

const DEFAULT_DESCRIPTION =
  "Search a municipality's catalog of digital e-services (Nordic Peak / Open ePlatform). Returns the top matches as structured records — name, description, category, login flag, provider, and click-through URL — for the LLM to summarise or link to.";

const inputSchema = {
  query: z
    .string()
    .min(1)
    .max(512)
    .describe(
      "Natural-language description of the service the user is looking for. " +
        "Examples: 'ansök om bygglov', 'snöröjning', 'förskoleplats'. (1-512 chars)",
    ),
  top_k: z
    .number()
    .int()
    .min(1)
    .max(25)
    .default(5)
    .describe("Number of e-services to return (1-25, default 5)"),
};

// Slightly larger than search_knowledge's cap — the structured records
// have more fields per hit but each record is short (no full body text).
const RESPONSE_CAP_BYTES = 4_096;

/**
 * Per-service search result. Field names are snake_case to match
 * `search_knowledge`'s JSON style — easier for the LLM to reason about a
 * consistent surface across tools.
 */
export type EserviceHit = {
  name: string;
  description: string;
  category: string | null;
  provider: typeof OPEN_EPLATFORM_PROVIDER;
  requires_login: boolean;
  is_external: boolean;
  service_url: string | null;
  municipality_name: string | null;
  /** Provenance/integrity tier of the e-service source (see `src/lib/authority/tiers.ts`). */
  authority_tier: AuthorityTier;
  score: number;
};

export type BuildSearchEservicesArgs = {
  toolName: string;
  config: SearchEservicesConfig;
  title?: string;
  description?: string;
  searchDeps?: SearchDeps;
};

export function buildSearchEservicesTool(args: BuildSearchEservicesArgs): ToolDefinition {
  const title = args.title ?? args.toolName;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  return {
    name: args.toolName,
    // Operators set the user-facing title via the templates / mcp_server_tool
    // row; fall back to the tool name so the MCP `tools/list` response always
    // surfaces something readable.
    title,
    description,
    inputSchema,
    annotations: READ_ONLY_ANNOTATIONS,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { title, description, inputSchema, annotations: READ_ONLY_ANNOTATIONS },
        async ({ query, top_k }) => {
          // Over-fetch raw chunk hits because we dedupe by page below
          // (multi-chunk per service emits 2-3 chunks per e-service — the
          // first 5 chunk hits often map to 2 services).
          const raw = await kNNOverCollections(
            args.config.collectionIds,
            query,
            Math.min(top_k * 4, 100),
            args.searchDeps,
            ["e_service"],
          );

          const projected = projectToEservices(raw);
          const limited = projected.hits.slice(0, top_k);
          const text = capJson(JSON.stringify({ results: limited }), RESPONSE_CAP_BYTES, limited);
          return { content: [{ type: "text", text }] };
        },
      );
    },
  };
}

type Projection = { hits: EserviceHit[] };

function projectToEservices(raw: RawSearchHit[]): Projection {
  // Multiple chunks (name, name+category, body) may share one page —
  // collapse on `source_url` and keep the best score per page so the
  // response is one row per service.
  const bestByUrl = new Map<string, RawSearchHit>();
  for (const r of raw) {
    const existing = bestByUrl.get(r.source_url);
    if (!existing || r.score > existing.score) {
      bestByUrl.set(r.source_url, r);
    }
  }

  const hits: EserviceHit[] = [];
  // Iterate in score order so the final list stays ranked.
  const ranked = [...bestByUrl.values()].sort((a, b) => b.score - a.score);

  for (const r of ranked) {
    // The query is scoped to the `e_service` derived table, so every hit is an
    // Open ePlatform page. Skip defensively if a row somehow lacks the
    // provider tag rather than emitting a half-empty record.
    if (!isOpenEplatformMetadata(r.page_metadata)) continue;
    // Re-parse defensively — the metadata blob is operator-supplied at
    // crawl time and the runner already validates, but a column write
    // could in theory bypass it; cheap re-check at read time keeps the
    // response shape honest.
    const meta = OpenEplatformPageMetadataSchema.parse(r.page_metadata);
    hits.push({
      name: meta.serviceName,
      description: meta.description,
      category: meta.category,
      provider: OPEN_EPLATFORM_PROVIDER,
      requires_login: meta.requiresLogin,
      is_external: meta.isExternal,
      service_url: meta.serviceUrl,
      municipality_name: meta.municipalityName,
      authority_tier: r.authority_tier,
      score: r.score,
    });
  }
  return { hits };
}

function capJson(initial: string, cap: number, results: EserviceHit[]): string {
  if (Buffer.byteLength(initial, "utf8") <= cap) return initial;
  const working = [...results];
  while (working.length > 0) {
    working.pop();
    const candidate = JSON.stringify({ results: working });
    if (Buffer.byteLength(candidate, "utf8") <= cap) return candidate;
  }
  return JSON.stringify({ results: [] });
}

/**
 * `search_knowledge` tool kind. Each MCP server may attach 0+ instances of
 * this tool; each instance has a wire-format `toolName` (what the MCP
 * client sees) and a config `{ collectionIds: <uuid>[] }` that pins the
 * set of Collections it searches across. So one MCP server can expose:
 *   - `search_knowledge`         → Collections A + B (same embedding model)
 *   - `search_knowledge_other`   → Collection C
 * …with the host listing them as two distinct tools the LLM can pick from.
 *
 * Invariant: all `collectionIds` in one tool must share the same
 * `embedding_model_id`. Validated at write time (see `addToolToMcpServer`)
 * AND defense-in-depth at search time (see `searchKnowledge`). Operators
 * with cross-model needs create separate tools.
 *
 * The input/output schema is pinned and CI-tested against
 * `tests/integration/golden/search_knowledge.json` so adding new tool
 * NAMES doesn't drift the SHAPE.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { registerAppResource } from "@modelcontextprotocol/ext-apps/server";
import {
  countDocumentsInScope,
  isTabularOnlyScope,
  searchKnowledge,
  type SearchDeps,
  type SearchHit,
} from "@/lib/mcp/search-service";
import { rerankHits, type RerankDeps } from "@/lib/mcp/rerank-service";
import { FORMAT_FAMILY_VALUES, type FormatFamily } from "@/lib/mcp/format-families";
import type { PageType } from "@/lib/db/chunk-embedding-tables";
import { loadAppBundle, MCP_APP_MIME_TYPE } from "@/lib/mcp/apps/bundle";
import { SEARCH_RESULTS_APP_CSS } from "@/lib/mcp/apps/host-css";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { ToolDefinition } from "@/lib/mcp/types";
import {
  SEARCH_KNOWLEDGE_KIND,
  SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES_DEFAULT,
  SEARCH_KNOWLEDGE_SNIPPET_MAX_CHARS,
} from "./search-knowledge-meta";
import { TOOL_KIND_METADATA } from "./tool-metadata";
import { extractImageRefs } from "@/lib/files/image-rewrite";
import { imageRefsToResourceLinks } from "@/lib/mcp/image-links";
import { hitsToCitations } from "@/lib/mcp/citations";
import {
  AUTHORITY_TIERS,
  AUTHORITY_TIER_VALUES,
  maxTier,
  provenanceEnvelope,
  type AuthorityTier,
} from "@/lib/authority/tiers";
import {
  recordQuerySignal,
  toRetrievedSources,
  type RetrievedSource,
} from "@/lib/analytics/query-signal";
import { loadConfig } from "@/lib/config";

/** `ui://` resource for the opt-in interactive search-results MCP App. */
export const SEARCH_RESULTS_RESOURCE_URI = "ui://search-results/cards";

function searchResultsAppHtml(): string {
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Search results</title>
    <style>${SEARCH_RESULTS_APP_CSS}</style>
  </head>
  <body>
    <main id="search-results" data-mcp-app="search-results/cards">
      <div id="results"></div>
    </main>
    <script>${loadAppBundle("search-results")}</script>
  </body>
</html>
`;
}

/**
 * Register the shared search-results `ui://` resource. A server may carry
 * several `search_knowledge` tools that opt into the UI; they share one
 * resource, so a second registration is a harmless duplicate we swallow.
 */
function registerSearchResultsApp(server: McpServer): void {
  try {
    registerAppResource(
      server,
      "search-results",
      SEARCH_RESULTS_RESOURCE_URI,
      { title: "Search results", description: "Interactive cards for search_knowledge hits." },
      (uri) => ({
        contents: [{ uri: uri.href, mimeType: MCP_APP_MIME_TYPE, text: searchResultsAppHtml() }],
      }),
    );
  } catch {
    // Already registered on this server — identical content, ignore.
  }
}

// Re-exported so existing server-side imports (`@/lib/mcp/tools/search-knowledge`)
// keep their surface. Client components should import the pure constants
// directly from `./search-knowledge-meta` to avoid pulling this module
// (which has Node-only transitive deps via search-service → db/client).
export { SEARCH_KNOWLEDGE_KIND, SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES_DEFAULT };

/** Source-type literals, shared by the operator config and the caller `filters`. */
const PAGE_TYPE_VALUES = [
  "e_service",
  "web_page",
  "file",
  "document",
  "feed_entry",
  "curated",
] as const satisfies readonly PageType[];

/** Canonical vocabulary tag key — mirrors `resource_tag.key` / `tag_vocabulary.key`. */
const TagKeySchema = z
  .string()
  .min(1)
  .max(60)
  .regex(/^[a-z0-9][a-z0-9-]*$/);

/**
 * Caller-side `filters.metadata`: up to 8 key/value pairs matched against
 * `source_document.metadata` by jsonb containment (ALL pairs must match).
 */
const MetadataFilterSchema = z
  .record(z.string().min(1).max(100), z.union([z.string().max(500), z.number(), z.boolean()]))
  .refine((m) => Object.keys(m).length <= 8, { message: "at most 8 metadata keys" });

export const SearchKnowledgeConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
  /**
   * Operator-pinned content-tag slice (ANY-of, controlled-vocabulary keys) —
   * the grant's knowledge-axis avgränsning, threaded here by the runtime
   * surface and the endpoint template alike. Compiled as an independent
   * predicate the caller's `filters.tags` can only narrow WITHIN, never widen
   * past. Omit for the whole corpus.
   */
  tags: z.array(TagKeySchema).min(1).optional(),
  /**
   * Operator-fixed page-type ceiling. Omit to allow every type in the
   * collection(s); set e.g. `["file"]` to restrict the tool to documents.
   * A deployment decision — it caps what the caller's `filters.types` can
   * reach (see `resolveSearchParams`), so it lives in config.
   */
  types: z.array(z.enum(PAGE_TYPE_VALUES)).min(1).optional(),
  /**
   * Operator-fixed provenance floor — the grant's Biba integrity level (see
   * `src/lib/authority/tiers.ts`). Only content at or above this tier is
   * returned; the caller may RAISE it per call but never lower it. Omit for no
   * floor. A deployment decision, so it lives in config.
   */
  authorityFloor: z.enum(AUTHORITY_TIER_VALUES).optional(),
  /**
   * When true, a result set that spans tiers is collapsed to its highest tier
   * present (drop lower-tier hits) — a hard isolation switch. Default off:
   * keep every hit above the floor and report the low-water-mark instead.
   */
  noMix: z.boolean().optional(),
  /**
   * Optional rerank model. When set, `precise` mode over-fetches candidates
   * and reranks them down to top_k. Unset → dense kNN order (current behavior).
   */
  rerankModelId: z.uuid().optional(),
});
export type SearchKnowledgeConfig = z.infer<typeof SearchKnowledgeConfigSchema>;

/** Retrieval strategy the caller picks per call. See `DEFAULT_DESCRIPTION`. */
export const SEARCH_KNOWLEDGE_MODES = ["precise", "broad"] as const;
export type SearchKnowledgeMode = (typeof SEARCH_KNOWLEDGE_MODES)[number];

/** Per-mode `top_k` default applied when the caller omits it. */
const TOP_K_DEFAULT_BY_MODE: Record<SearchKnowledgeMode, number> = {
  precise: 5,
  broad: 10,
};

const DEFAULT_DESCRIPTION =
  "Semantic search over a knowledge collection. Pass a concise query (3-10 words) that captures the topic — do NOT echo the question verbatim and do NOT repeat words. `mode` picks the strategy: `precise` returns a few tight, chunk-level snippets (best for a specific fact or short answer); `broad` (default) expands each hit to its full source page and returns more results (best for synthesis or explanation). Optional `filters.types` narrows which source kinds are searched. Returns one `resource` content block per hit; each resource's text opens with a source attribution header (title + section), and `resource.uri` + `_meta.ladan.*` carry citation metadata.";

/**
 * An ISO-8601 date (`2026-01-31`) or date-time (`2026-01-31T00:00:00Z`). Kept
 * permissive — any string `Date.parse` accepts — because the value is bound as
 * a SQL parameter and re-validated by the `::timestamptz` cast server-side, so
 * there's no injection surface and Postgres is the authority on the format.
 */
const IsoDateString = z
  .string()
  .min(1)
  .max(40)
  .refine((v) => !Number.isNaN(Date.parse(v)), {
    message: "must be an ISO-8601 date or date-time",
  });

/**
 * Pinned input schema for the `search_knowledge` tool. Exported so the
 * operator playground (`src/app/actions/tool-playground.ts`) can parse
 * incoming params against the SAME constraints the MCP wire uses — no
 * drift between "what the LLM submits" and "what the playground submits".
 */
export const SearchKnowledgeInputSchema = z.object({
  query: z
    .string()
    .min(1)
    .max(512)
    .describe(
      "3-10 words describing the topic to retrieve. Avoid full sentences and repeated words.",
    ),
  mode: z
    .enum(SEARCH_KNOWLEDGE_MODES)
    .default("broad")
    .describe(
      "Retrieval strategy. `precise`: a few tight, chunk-level snippets for a specific fact. `broad` (default): full-page context and more results for synthesis or explanation.",
    ),
  top_k: z
    .number()
    .int()
    .min(1)
    .max(25)
    .optional()
    .describe(
      "Number of results to return (1-25). Defaults to 5 in precise mode, 10 in broad mode.",
    ),
  sort: z
    .enum(["relevance", "recency"])
    .default("relevance")
    .describe(
      "Result ordering. `relevance` (default) ranks by match quality. `recency` returns the most recent matching content first, by publish/modify date — use it for 'latest', 'senaste' or 'what's new' questions. Combine with `filters.date_from`/`date_to` to bound a window.",
    ),
  filters: z
    .object({
      types: z
        .array(z.enum(PAGE_TYPE_VALUES))
        .min(1)
        .optional()
        .describe(
          "Restrict to these source kinds. Narrows within the tool's configured types; values outside that set are ignored.",
        ),
      date_from: IsoDateString.optional().describe(
        "Only content dated on or after this ISO-8601 date (inclusive). Filters by publish/modify date, falling back to when the page was fetched.",
      ),
      date_to: IsoDateString.optional().describe(
        "Only content dated on or before this ISO-8601 date (inclusive). Pair with `date_from` for a window.",
      ),
      path_prefix: z
        .array(z.string().min(1))
        .min(1)
        .max(64)
        .optional()
        .describe(
          'Restrict to documents under this folder subtree (ancestor chain, root-first), e.g. ["Shared Documents","HR"] returns everything in HR and below. Only documents pushed with a folder path match; crawled pages and uploaded files are excluded when set.',
        ),
      authority_floor: z
        .enum(AUTHORITY_TIER_VALUES)
        .optional()
        .describe(
          "Minimum provenance/authority tier to return (contractual_or_legal > approved > reviewed > draft > unverified). Raises the grant's configured floor for this call; it can never go below it. Use when an answer must rest on authoritative sources only.",
        ),
      tags: z
        .array(TagKeySchema)
        .min(1)
        .max(16)
        .optional()
        .describe(
          'Restrict to content carrying ANY of these tag keys (controlled vocabulary, e.g. ["bygglov","avgifter"]). Matches tags on the document or its source. Narrows within the tool\'s configured tag slice when one is set. Unknown keys simply match nothing.',
        ),
      formats: z
        .array(z.enum(FORMAT_FAMILY_VALUES))
        .min(1)
        .optional()
        .describe(
          'Restrict to document formats, e.g. ["pdf"] to find forms and official documents, ["html"] for web pages. Families map to concrete MIME types server-side.',
        ),
      metadata: MetadataFilterSchema.optional().describe(
        'Key/value filter over document metadata supplied at ingest (push payloads, crawler signals), e.g. {"department": "miljö"}. ALL pairs must match. Documents without that metadata are excluded.',
      ),
    })
    .optional()
    .describe("Optional metadata filters applied before ranking."),
});

/**
 * Collapse the caller's mode/top_k/filters and the operator's config into the
 * concrete `searchKnowledge` options. Shared by the live MCP handler and the
 * playground dispatcher (`run-tool.ts`) so both resolve identically.
 *
 * - `top_k` falls back to the per-mode default when omitted.
 * - `expand` is on only in `broad` mode (page-level context); `precise`
 *   returns chunk-level snippets.
 * - Effective `types` = operator ceiling ∩ caller filter. The operator's
 *   config is authoritative: a caller filter that lands fully outside it is
 *   ignored (we fall back to the ceiling) rather than returning nothing.
 */
export function resolveSearchParams(
  params: {
    mode?: SearchKnowledgeMode;
    top_k?: number;
    sort?: "relevance" | "recency";
    filters?: {
      types?: PageType[];
      date_from?: string;
      date_to?: string;
      path_prefix?: string[];
      authority_floor?: AuthorityTier;
      tags?: string[];
      formats?: FormatFamily[];
      metadata?: Record<string, string | number | boolean>;
    };
  },
  config: {
    types?: PageType[];
    authorityFloor?: AuthorityTier;
    noMix?: boolean;
    tags?: string[];
  },
): {
  topK: number;
  expand: boolean;
  types: PageType[] | undefined;
  sort: "relevance" | "recency";
  dateFrom: string | undefined;
  dateTo: string | undefined;
  pathPrefix: string[] | undefined;
  authorityFloor: AuthorityTier | undefined;
  noMix: boolean;
  tags: string[] | undefined;
  tagCeiling: string[] | undefined;
  formats: FormatFamily[] | undefined;
  metadata: Record<string, string | number | boolean> | undefined;
} {
  const mode = params.mode ?? "broad";
  const topK = params.top_k ?? TOP_K_DEFAULT_BY_MODE[mode];
  const expand = mode === "broad";
  const sort = params.sort ?? "relevance";

  const ceiling = config.types;
  const requested = params.filters?.types;
  let types: PageType[] | undefined;
  if (!requested) {
    types = ceiling;
  } else if (!ceiling) {
    types = requested;
  } else {
    const narrowed = requested.filter((t) => ceiling.includes(t));
    types = narrowed.length > 0 ? narrowed : ceiling;
  }

  // Authority floor: the caller may only RAISE the operator's floor, never go
  // below it (Biba — a subject can raise its own integrity level, not lower it).
  const configFloor = config.authorityFloor;
  const requestedFloor = params.filters?.authority_floor;
  const authorityFloor =
    configFloor && requestedFloor
      ? maxTier(configFloor, requestedFloor)
      : (configFloor ?? requestedFloor);

  return {
    topK,
    expand,
    types,
    sort,
    dateFrom: params.filters?.date_from,
    dateTo: params.filters?.date_to,
    pathPrefix: params.filters?.path_prefix,
    authorityFloor,
    noMix: config.noMix ?? false,
    // Tags compose as an AND of two ANY-sets: the operator's pinned slice
    // (`tagCeiling`) and the caller's narrowing (`tags`) each compile to their
    // own predicate in the search service, so the caller can only narrow
    // WITHIN the ceiling — a caller set disjoint from the pin returns nothing,
    // which is honest (unlike `types`, tag sets have no useful fallback).
    tags: params.filters?.tags,
    tagCeiling: config.tags,
    formats: params.filters?.formats,
    metadata: params.filters?.metadata,
  };
}

export type BuildSearchKnowledgeArgs = {
  toolName: string;
  config: SearchKnowledgeConfig;
  title?: string;
  description?: string;
  /**
   * Auto-generated corpus scope line appended to the DEFAULT description
   * (collection names + audience descriptions — the tool-selection signal).
   * The materialize layer passes "" when an operator override is in effect.
   */
  scopeSuffix?: string;
  searchDeps?: SearchDeps;
  /**
   * MCP request context — when supplied, the tool stamps `mcp_server_id`
   * on the `usage_event` row so per-server cost rollups work. Optional
   * for backwards-compat with playground / runTool which doesn't have
   * the MCP HTTP context.
   */
  ctx?: ToolContext;
  /**
   * Opt-in: advertise the interactive search-results MCP App and emit
   * `structuredContent` for it. Off by default so the tool's wire shape (and
   * the pinned golden) are unchanged.
   */
  resultUi?: boolean;
  /** Test-injection seam for the reranker (used when `config.rerankModelId` is set). */
  rerankDeps?: RerankDeps;
};

/** Candidate over-fetch + ceiling when reranking precise-mode results. */
const RERANK_POOL_FACTOR = 5;
const RERANK_POOL_CEILING = 50;

export function buildSearchKnowledgeTool(args: BuildSearchKnowledgeArgs): ToolDefinition {
  const meta = TOOL_KIND_METADATA[SEARCH_KNOWLEDGE_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = (args.description ?? DEFAULT_DESCRIPTION) + (args.scopeSuffix ?? "");
  const annotations = meta.defaultAnnotations;
  const inputSchema = SearchKnowledgeInputSchema.shape;
  return {
    name: args.toolName,
    title,
    description,
    annotations,
    inputSchema,
    register(server: McpServer) {
      if (args.resultUi) registerSearchResultsApp(server);
      server.registerTool(
        args.toolName,
        {
          title,
          description,
          inputSchema,
          annotations,
          ...(args.resultUi ? { _meta: { ui: { resourceUri: SEARCH_RESULTS_RESOURCE_URI } } } : {}),
        },
        async ({ query, mode, top_k, sort, filters }, extra) => {
          const mcpServerId = args.ctx?.mcpServerId ?? null;
          const mcpSessionId = typeof extra?.sessionId === "string" ? extra.sessionId : null;
          // Captured for the query_signal row recorded in `finally`. The audit
          // log holds the query but not the retrieval outcome, so the gap miner
          // reads these instead.
          let hitCount = 0;
          let topScore: number | null = null;
          let retrieved: RetrievedSource[] | null = null;
          let outcome: "ok" | "error" | "redirected" = "ok";
          try {
            const {
              topK,
              expand,
              types,
              sort: resolvedSort,
              dateFrom,
              dateTo,
              pathPrefix,
              authorityFloor,
              noMix,
              tags,
              tagCeiling,
              formats,
              metadata,
            } = resolveSearchParams({ mode, top_k, sort, filters }, args.config);
            const attribution = {
              mcpServerId,
              mcpSessionId,
              toolName: args.toolName,
              apiKeyId: args.ctx?.apiKeyId ?? null,
            };
            // Rerank only precise mode (chunk-level hits) when a model is set.
            // A recency sort is the caller's explicit ordering, so skip the
            // relevance rerank — it would undo the date ordering.
            const reranking =
              (mode ?? "broad") === "precise" &&
              !!args.config.rerankModelId &&
              resolvedSort !== "recency";
            const fetchK = reranking
              ? Math.min(Math.max(topK * RERANK_POOL_FACTOR, 20), RERANK_POOL_CEILING)
              : topK;
            const hits = await searchKnowledge(
              {
                collectionIds: args.config.collectionIds,
                query,
                topK: fetchK,
                expand,
                types,
                dateFrom,
                dateTo,
                pathPrefix,
                authorityFloor,
                tags,
                tagCeiling,
                formats,
                metadata,
                sort: resolvedSort,
                attribution,
              },
              args.searchDeps,
            );
            const reranked = reranking
              ? await rerankHits(
                  {
                    rerankModelId: args.config.rerankModelId!,
                    query,
                    hits,
                    topN: topK,
                    attribution,
                  },
                  args.rerankDeps,
                )
              : hits;
            // No-mix isolation: collapse a tier-spanning set to its highest tier
            // present (a set-level low-water-mark raise, distinct from the floor).
            const finalHits = noMix ? collapseToTopTier(reranked) : reranked;
            hitCount = finalHits.length;
            // Hits arrive sorted by score desc, so the first hit's score is the top.
            topScore = finalHits[0]?.score ?? null;
            retrieved = toRetrievedSources(finalHits);
            // Scope size for the coverage envelope (TTL-cached). Best-effort:
            // a counting failure must not fail the search itself.
            const scopeDocuments = await countDocumentsInScope(args.config.collectionIds).catch(
              () => null,
            );
            // Zero hits over a scope with no searchable text but tabular
            // datasets present is by construction, not a content gap: dataset
            // files are never chunked/embedded. Redirect the model to the
            // dataset tools in the same turn and record the signal as a
            // routing correction so gap mining never mints a phantom gap.
            if (finalHits.length === 0) {
              const tabularOnly = await isTabularOnlyScope(args.config.collectionIds).catch(
                () => false,
              );
              if (tabularOnly) {
                outcome = "redirected";
                return tabularRedirectResult();
              }
            }
            return formatSearchKnowledgeResponse(finalHits, {
              ...(args.resultUi ? { query, resultUi: true } : {}),
              ...(scopeDocuments !== null ? { coverage: { scopeDocuments } } : {}),
            });
          } catch (err) {
            outcome = "error";
            throw err;
          } finally {
            await recordQuerySignal({
              toolKind: SEARCH_KNOWLEDGE_KIND,
              toolName: args.toolName,
              query,
              mcpServerId,
              mcpSessionId,
              apiKeyId: args.ctx?.apiKeyId ?? null,
              collectionId: args.config.collectionIds[0] ?? null,
              hitCount,
              topScore,
              retrieved,
              result: outcome,
            });
          }
        },
      );
    },
  };
}

/**
 * Single source of truth for the spec-conformant MCP wire payload the LLM
 * receives. Used by:
 *   - `buildSearchKnowledgeTool` for the actual MCP response
 *   - the operator playground action so the "LLM view" tab shows the same
 *     bytes the LLM would actually consume (after `JSON.stringify`).
 *
 * Shape: one `type: "resource"` block per hit. Each resource's `text` opens
 * with a model-visible attribution header (`**title** — section`) and then
 * the snippet, so a generic host surfaces the source to the LLM without
 * depending on `_meta` (which the MCP spec does not require hosts to feed the
 * model). `_meta.ladan.*` mirrors the same attribution for Ladan-aware
 * clients that render structured citations; `resource.uri` is the stable
 * citation identity — `page.url` for crawl hits,
 * `ladan://collection/{slug}/file/{id}#chunk-{cid}` for collection-scoped
 * file hits. A zero-hits result is a single `type: "text"` "No matches."
 * sentinel so the model can tell "empty" from "broken".
 *
 * Truncation: when the serialized payload exceeds the cap, the lowest-score
 * resource is dropped until the payload fits. `_meta.ladan.truncated` flips
 * to `true` on the CallToolResult itself when any resource was dropped.
 */
export type FormatSearchKnowledgeOptions = {
  /** The query, echoed into `structuredContent` for the search-results UI. */
  query?: string;
  /**
   * Emit the search-results MCP App's `query` + `hits` cards alongside the
   * always-present `structuredContent.citations`. Off by default; the uniform
   * citations array is emitted regardless.
   */
  resultUi?: boolean;
  /**
   * Wire-format byte ceiling. Defaults to the operator-configured
   * `SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES` (see `src/lib/config.ts`); pass an
   * explicit value only to pin the cap in a test.
   */
  capBytes?: number;
  /**
   * Scope coverage for the result envelope: how many indexed documents the
   * search ran over. When set, the result gains a trailing model-visible
   * coverage line (hits / distinct sources / scope size) plus a
   * `structuredContent.coverage` mirror — so the model can judge whether a
   * top-k answer is exhaustive ("8 hits out of 12 documents") or a thin
   * sample ("8 hits out of 40 000") instead of silently assuming the former.
   */
  coverage?: { scopeDocuments: number };
};

export function formatSearchKnowledgeResponse(
  hits: SearchHit[],
  options?: FormatSearchKnowledgeOptions,
): CallToolResult {
  const capBytes = options?.capBytes ?? loadConfig().SEARCH_KNOWLEDGE_RESPONSE_CAP_BYTES;
  // Hits arrive sorted by score desc — truncating the tail drops the
  // lowest-relevance results first. `structuredContent` (incl. the citations
  // array) is part of `result`, so the cap check measures it and truncates it
  // in lockstep.
  const buildIfFits = (count: number): CallToolResult | null => {
    const result = buildResult(hits.slice(0, count), count < hits.length, capBytes, options);
    return Buffer.byteLength(JSON.stringify(result), "utf8") <= capBytes ? result : null;
  };

  // Fast path — the whole result fits (the common case): one serialization.
  const full = buildIfFits(hits.length);
  if (full) return full;

  // Over cap: bisect for the largest prefix that fits — O(log n) serializations
  // of a near-cap-sized payload instead of one per dropped hit. Result size is
  // treated as monotonic in the prefix length; the per-hit snippet budget grows
  // as hits drop, but each block is capped at its natural length, so adding a
  // hit never shrinks the total in practice.
  let lo = 0;
  let hi = hits.length - 1;
  let best: CallToolResult | null = null;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const candidate = buildIfFits(mid);
    if (candidate) {
      best = candidate;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  // `best === null` only when even the zero-hit sentinel exceeds the cap
  // (pathologically small capBytes) — return it anyway, as before.
  return best ?? buildResult([], true, capBytes, options);
}

function structuredContentFor(
  hits: SearchHit[],
  options: FormatSearchKnowledgeOptions | undefined,
): Record<string, unknown> {
  // Uniform citation contract — present on every result so any host (or AI SDK
  // Elements' Sources view) renders a sources list without special-casing this
  // tool, identical to overview/deep_research/qa (see lib/mcp/citations.ts).
  const structured: Record<string, unknown> = { citations: hitsToCitations(hits) };
  if (options?.coverage) {
    structured.coverage = {
      returned_hits: hits.length,
      distinct_sources: distinctSourceCount(hits),
      scope_documents: options.coverage.scopeDocuments,
    };
  }
  const provenanceEnv = provenanceEnvelope(hits.map((h) => h.authorityTier));
  if (hasProvenanceSignal(provenanceEnv)) {
    structured.provenance = {
      tiers: provenanceEnv.histogram,
      effective_integrity: provenanceEnv.effectiveIntegrity,
      mixed: provenanceEnv.mixed,
    };
  }
  // The interactive search-results MCP App additionally reads `query` + `hits`
  // (title/uri/score/snippet cards); emit those only when the UI is opted in.
  if (options?.resultUi) {
    structured.query = options.query ?? "";
    structured.hits = hits.map((hit) => ({
      title: hit.title?.trim().length ? hit.title.trim() : hostnameOf(hit.source_url),
      uri: citationUriFor(hit),
      score: hit.score,
      snippet: truncateSnippet(hit.text, SEARCH_KNOWLEDGE_SNIPPET_MAX_CHARS),
    }));
  }
  return structured;
}

/** Distinct owning documents/files among the hits (a page and its chunks count once). */
function distinctSourceCount(hits: SearchHit[]): number {
  return new Set(hits.map((h) => h.sourceId)).size;
}

/**
 * Drop every hit below the highest tier present (no-mix isolation). A pure
 * set-level low-water-mark raise: when a higher tier matched, lower-tier hits
 * are discarded so the answer rests only on its most authoritative sources.
 */
function collapseToTopTier(hits: SearchHit[]): SearchHit[] {
  const top = provenanceEnvelope(hits.map((h) => h.authorityTier)).topTier;
  if (!top) return hits;
  return hits.filter((h) => h.authorityTier === top);
}

/**
 * True once the corpus carries an actual classification signal: at least one
 * hit and something raised above the `unverified` no-claim baseline. An
 * all-`unverified` set (the default for deployments that never classify) has no
 * provenance worth reporting, so the line/structured/_meta provenance are all
 * suppressed — keeping the authority axis inert until an operator adopts it.
 */
function hasProvenanceSignal(env: ReturnType<typeof provenanceEnvelope>): boolean {
  return env.effectiveIntegrity !== null && env.topTier !== "unverified";
}

/**
 * Model-visible provenance line: the tier histogram (highest first) plus the
 * Biba low-water-mark (`effective integrity`) and a `mixed` marker. English on
 * purpose, like the Coverage line — a machine-readable marker, not UI chrome.
 */
function provenanceLine(env: ReturnType<typeof provenanceEnvelope>): string | null {
  if (!hasProvenanceSignal(env)) return null;
  const parts = [...AUTHORITY_TIERS]
    .reverse()
    .filter((t) => env.histogram[t])
    .map((t) => `${t} ×${env.histogram[t]}`);
  const mixed = env.mixed ? " (mixed)" : "";
  return `Provenance: ${parts.join(", ")} — effective integrity: ${env.effectiveIntegrity}${mixed}.`;
}

/**
 * Zero-hits sentinel. A terse English marker so the LLM can detect the
 * no-matches case unambiguously; clients can swap it for their own wording.
 * Kept content-only (no wrapper prose) for the same locale-neutrality reason
 * as the attribution header.
 */
const NO_MATCHES_TEXT = "No matches.";

/**
 * Redirect sentinel for a tabular-only scope — the mirror of the dataset
 * tools' "not tabular" pointer. English machine-readable marker like
 * `NO_MATCHES_TEXT`; names the tools whether or not this endpoint exposes
 * them (the model discovers the actual surface from its tool list).
 */
const TABULAR_ONLY_REDIRECT_TEXT =
  "No text content to search — the knowledge space(s) in scope hold tabular datasets, which are queried with SQL instead of semantic search. Use `list_datasets` to enumerate them, `inspect_dataset` for schema and sample rows, and `query_dataset` to answer the question.";

function tabularRedirectResult(): CallToolResult {
  return {
    content: [{ type: "text", text: TABULAR_ONLY_REDIRECT_TEXT }],
    isError: false,
    // Empty-but-present citations array keeps the "every retrieval result
    // carries structuredContent.citations" invariant for hosts.
    structuredContent: { citations: [], redirected_to: "datasets" },
  };
}

function buildResult(
  hits: SearchHit[],
  truncated: boolean,
  capBytes: number,
  options?: FormatSearchKnowledgeOptions,
): CallToolResult {
  // Zero hits: a single text sentinel so the model can distinguish "no
  // matches" from an empty/failed call. With hits, attribution rides inside
  // each resource's own text (model-visible without `_meta`), so there is no
  // separate index block to keep in sync with the resource list.
  if (hits.length === 0) {
    return {
      content: [{ type: "text", text: NO_MATCHES_TEXT }],
      isError: false,
      // Empty-but-present citations array keeps the "every retrieval result
      // carries structuredContent.citations" invariant for hosts.
      structuredContent: structuredContentFor(hits, options),
    };
  }
  // Heuristic pre-trim only — the real ceiling is the drop-loop in
  // `formatSearchKnowledgeResponse`, which measures the whole serialized
  // payload. 200 bytes covers the `isError`/`_meta`/structuredContent wrapper.
  const overhead = 200;
  const perResourceBudget = Math.floor((capBytes - overhead) / hits.length);
  // Per hit: the Markdown citation block, then a typed `resource_link` for each
  // image it references. The link reuses the inline URL verbatim so a host can
  // dedup the typed block against the inline `![](…)` token (inline wins); when
  // the snippet is truncated past an image, the link is the only surface left.
  const result: CallToolResult = {
    content: hits.flatMap((hit) => [
      toResourceBlock(hit, perResourceBudget),
      ...imageLinkBlocks(hit),
    ]),
    isError: false,
  };
  const env = provenanceEnvelope(hits.map((h) => h.authorityTier));
  if (options?.coverage) {
    // Model-visible coverage line (hosts are not required to surface
    // structuredContent / _meta to the model). English on purpose, like the
    // "No matches." sentinel — a machine-readable marker, not UI chrome.
    result.content.push({
      type: "text",
      text: `Coverage: ${hits.length} hits from ${distinctSourceCount(hits)} distinct sources, out of ${options.coverage.scopeDocuments} indexed documents in scope.`,
    });
  }
  // Provenance envelope: which tiers fed the answer + the low-water-mark, so the
  // model sees when authoritative content got mixed with weaker sources. Emitted
  // on every hit-bearing result (not gated on coverage) so it stays consistent
  // across search_knowledge, expand_context, and deep_retrieve.
  const line = provenanceLine(env);
  if (line) result.content.push({ type: "text", text: line });
  result.structuredContent = structuredContentFor(hits, options);
  result._meta = {
    ...(truncated ? { "ladan.truncated": true } : {}),
    ...(hasProvenanceSignal(env)
      ? {
          "ladan.provenance": {
            tiers: env.histogram,
            effectiveIntegrity: env.effectiveIntegrity,
            mixed: env.mixed,
          },
        }
      : {}),
  };
  return result;
}

/**
 * Model-visible attribution prepended to each resource's `text`. This — not
 * `_meta` — is what a generic host shows the LLM, so the source title +
 * locator must live here for the model to cite. Content-derived only (title,
 * section, page numbers); no English wrapper words, so it reads naturally in
 * any locale. `_meta.ladan.*` mirrors the same fields for structured clients.
 */
function attributionHeader(hit: SearchHit): string {
  const label = hit.title?.trim().length ? hit.title.trim() : hostnameOf(hit.source_url);
  const locator = locatorFor(hit);
  let head = locator ? `**${label}** — ${locator}` : `**${label}**`;
  if (hit.sourceType === "crawl-file" && hit.linkedFromTitle) {
    head += ` (via ${hit.linkedFromTitle})`;
  }
  if (hit.folderPath && hit.folderPath.length > 0) {
    head += ` [${hit.folderPath.join(" / ")}]`;
  }
  // Provenance marker so the model can weigh each source's authority and cite
  // "per SFS …" vs "a forum post". English token by design — like the Coverage
  // / Provenance lines, a machine-readable marker, not localized chrome.
  head += ` {${hit.authorityTier.replace(/_/g, " ")}}`;
  return head;
}

function locatorFor(hit: SearchHit): string | null {
  if (hit.pageRange) {
    return hit.pageRange.includes("-") ? `pages ${hit.pageRange}` : `page ${hit.pageRange}`;
  }
  const headings = headingsFor(hit);
  return headings.length === 0 ? null : headings.join(" / ");
}

/**
 * Every H2–H6 heading inside the chunk (or the file's stored heading path
 * for file hits). The markdown splitter often packs several sibling
 * sections into one chunk — e.g. `### Måndag` through `### Söndag` for a
 * weekday-hours table — so a single-heading locator hides what the chunk
 * actually covers and steers the LLM away from facts it really does
 * contain. Joining all headings keeps the TOC line scannable while telling
 * the LLM the chunk spans those subjects. Cap at 6 to keep the summary
 * tight.
 */
const HEADINGS_PER_HIT_CAP = 6;

function headingsFor(hit: SearchHit): string[] {
  if (hit.section) return [hit.section];
  return collectHeadings(hit.text);
}

function collectHeadings(text: string): string[] {
  // Scan line by line; markdown headings are anchored at start-of-line. The
  // chunker's `# {title}\n\n` prefix is H1, excluded by the `{2,6}` repeat.
  const out: string[] = [];
  for (const line of text.split("\n")) {
    const m = /^(#{2,6})\s+(.+?)\s*$/.exec(line);
    if (m && m[2]) {
      out.push(m[2]);
      if (out.length >= HEADINGS_PER_HIT_CAP) break;
    }
  }
  return out;
}

function toResourceBlock(hit: SearchHit, budgetChars: number): CallToolResult["content"][number] {
  const meta: Record<string, unknown> = {
    "ladan.title": hit.title ?? hostnameOf(hit.source_url),
    "ladan.sourceType": hit.sourceType,
    "ladan.sourceId": hit.sourceId,
    "ladan.score": hit.score,
    "ladan.authorityTier": hit.authorityTier,
    // The original source's MIME type (text/html, application/pdf, …). The
    // resource block's own `mimeType` describes the payload we embed — which is
    // always Markdown — so the source type lives here instead.
    "ladan.sourceMimeType": hit.mimeType,
  };
  if (hit.sourceType === "file" || hit.sourceType === "document") {
    meta["ladan.chunkId"] = hit.chunkId;
    if (hit.pageRange) meta["ladan.pageRange"] = hit.pageRange;
  } else if (hit.sourceType === "crawl-file") {
    if (hit.crawledAt) meta["ladan.crawledAt"] = hit.crawledAt;
    if (hit.pageRange) meta["ladan.pageRange"] = hit.pageRange;
    if (hit.linkedFromUrl) meta["ladan.linkedFromUrl"] = hit.linkedFromUrl;
    if (hit.linkedFromTitle) meta["ladan.linkedFromTitle"] = hit.linkedFromTitle;
  } else {
    if (hit.crawledAt) meta["ladan.crawledAt"] = hit.crawledAt;
    if (hit.publishedAt) meta["ladan.publishedAt"] = hit.publishedAt;
    if (hit.modifiedAt) meta["ladan.modifiedAt"] = hit.modifiedAt;
  }
  if (hit.expanded) {
    meta["ladan.expanded"] = true;
    if (hit.matchedChunks != null) meta["ladan.matchedChunks"] = hit.matchedChunks;
  }
  const headings = headingsFor(hit);
  if (headings.length > 0) meta["ladan.section"] = headings.join(" / ");
  if (hit.folderPath && hit.folderPath.length > 0) meta["ladan.folderPath"] = hit.folderPath;

  // The attribution header is model-visible text, so it counts against the
  // per-resource budget; reserve its length and give the remainder to the
  // snippet body.
  const header = attributionHeader(hit);
  const snippetBudget = Math.max(0, budgetChars - header.length);
  const maxChars = hit.expanded
    ? snippetBudget
    : Math.min(snippetBudget, SEARCH_KNOWLEDGE_SNIPPET_MAX_CHARS);
  return {
    type: "resource",
    // Citation snippet for both the model (to ground its answer) and the user
    // (rendered as Markdown). `audience` is the spec's display/consumption gate.
    annotations: { audience: ["user", "assistant"] },
    resource: {
      uri: citationUriFor(hit),
      // Describes the embedded `text` payload, which is Markdown for every hit
      // (the indexer converts HTML/PDF/DOCX → Markdown). NOT the source's type —
      // that's surfaced as `_meta["ladan.sourceMimeType"]`.
      mimeType: "text/markdown",
      text: `${header}\n\n${truncateSnippet(hit.text, maxChars)}`,
      _meta: meta,
    },
  };
}

/**
 * Typed `resource_link` blocks mirroring the inline Markdown images in a hit —
 * the by-the-book structured signal for hosts that render image content blocks
 * (the inline `![](…)` token stays in the resource text for Markdown hosts).
 */
function imageLinkBlocks(hit: SearchHit): CallToolResult["content"] {
  return imageRefsToResourceLinks(extractImageRefs(hit.text));
}

function truncateSnippet(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, maxChars - 1).trimEnd() + "…";
}

function citationUriFor(hit: SearchHit): string {
  if (hit.sourceType === "crawl-page") return hit.source_url;
  if (hit.sourceType === "document") {
    if (hit.collectionSlug) {
      return `ladan://collection/${hit.collectionSlug}/document/${hit.sourceId}#chunk-${hit.chunkId}`;
    }
    return hit.source_url;
  }
  // File hits: build the ladan:// scheme using the collection slug
  // when available. Session-scoped files (no collection) fall back to the
  // internal source_url; they shouldn't appear in search_knowledge results
  // in practice but the fallback keeps the URI well-formed if they do.
  if (hit.collectionSlug) {
    return `ladan://collection/${hit.collectionSlug}/file/${hit.sourceId}#chunk-${hit.chunkId}`;
  }
  return hit.source_url;
}

function hostnameOf(url: string): string {
  try {
    return new URL(url, "http://placeholder.local").hostname;
  } catch {
    return url;
  }
}

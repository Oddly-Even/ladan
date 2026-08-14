/**
 * `deep_retrieve` tool kind — the "thick" retrieval tool.
 *
 * Where `search_knowledge` is one-shot kNN, `deep_retrieve` runs a
 * server-side multi-hop retrieval + relevance-grading loop (see
 * `src/lib/llm/graphs/deep-retrieve.ts`) and returns the *ranked, grounded
 * chunks* — NOT a finished answer. The client model composes the answer
 * from these chunks, so the wire shape is byte-identical to
 * `search_knowledge` (`formatSearchKnowledgeResponse`): one `resource` block
 * per hit whose `text` opens with a model-visible attribution header and
 * carries `_meta.ladan.*` citation metadata (zero hits → a "No matches." text
 * block).
 *
 * The relevance judge is the operator-configured completion model (config
 * `completionModelId`). The loop is bounded by `maxHops`. While it runs the
 * handler emits best-effort `notifications/progress` so hosts can show
 * "searching… grading… assembling" — but correctness never depends on the
 * client rendering them (ADR §8).
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerRequest, ServerNotification } from "@modelcontextprotocol/sdk/types.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { PageType } from "@/lib/db/chunk-embedding-tables";
import {
  runDeepRetrieve,
  type DeepRetrieveGraphDeps,
  type DeepRetrieveProgress,
} from "@/lib/llm/graphs/deep-retrieve";
import { rerankHits, type RerankDeps } from "@/lib/mcp/rerank-service";
import { FORMAT_FAMILY_VALUES } from "@/lib/mcp/format-families";
import { formatSearchKnowledgeResponse } from "./search-knowledge";
import { TOOL_KIND_METADATA } from "./tool-metadata";

export const DEEP_RETRIEVE_KIND = "deep_retrieve" as const;

/** Source-type literals shared by the operator config and caller `filters`. */
const PAGE_TYPE_VALUES = [
  "e_service",
  "web_page",
  "file",
  "document",
  "feed_entry",
  "curated",
] as const satisfies readonly PageType[];

/** Canonical vocabulary tag key — mirrors `search_knowledge`'s schema. */
const TagKeySchema = z
  .string()
  .min(1)
  .max(60)
  .regex(/^[a-z0-9][a-z0-9-]*$/);

/** Caller `filters.metadata`: ≤8 pairs, jsonb-containment (ALL must match). */
const MetadataFilterSchema = z
  .record(z.string().min(1).max(100), z.union([z.string().max(500), z.number(), z.boolean()]))
  .refine((m) => Object.keys(m).length <= 8, { message: "at most 8 metadata keys" });

export const DeepRetrieveConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
  /** completion_model.id used as the relevance judge inside the loop. */
  completionModelId: z.uuid(),
  /** Operator-fixed page-type ceiling (caps the caller's `filters.types`). */
  types: z.array(z.enum(PAGE_TYPE_VALUES)).min(1).optional(),
  /**
   * Operator-pinned content-tag slice (ANY-of vocabulary keys) — same
   * semantics as `search_knowledge`'s config: an independent predicate the
   * caller's `filters.tags` can only narrow within.
   */
  tags: z.array(TagKeySchema).min(1).optional(),
  /** Max retrieval rounds. Bounds judge calls + latency. */
  maxHops: z.number().int().min(1).max(5).default(3),
  /** Optional rerank model. When set, the final candidate pool is reranked down to top_k. */
  rerankModelId: z.uuid().optional(),
});
export type DeepRetrieveConfig = z.infer<typeof DeepRetrieveConfigSchema>;

/** Default final result count when the caller omits `top_k`. */
const DEFAULT_TOP_K = 8;

const DEFAULT_DESCRIPTION =
  "Deep, multi-hop search over a knowledge collection for hard or broad questions. Runs an internal retrieve → grade → refine loop and returns the most relevant, grounded passages — NOT a finished answer; you compose the answer from them. Prefer this over a plain search when one query is unlikely to surface everything (comparisons, multi-part questions, synthesis). Slower and more expensive than a single search, so use it when depth matters. Returns one `resource` content block per hit; each resource's text opens with a source attribution header (title + section), and `resource.uri` + `_meta.ladan.*` carry citation metadata.";

export const DeepRetrieveInputSchema = z.object({
  query: z
    .string()
    .min(1)
    .max(512)
    .describe("The question or topic to research, in natural language."),
  top_k: z
    .number()
    .int()
    .min(1)
    .max(25)
    .optional()
    .describe("Number of ranked passages to return (1-25, default 8)."),
  filters: z
    .object({
      types: z
        .array(z.enum(PAGE_TYPE_VALUES))
        .min(1)
        .optional()
        .describe(
          "Restrict to these source kinds. Narrows within the tool's configured types; values outside that set are ignored.",
        ),
      date_from: z
        .string()
        .min(1)
        .max(40)
        .refine((v) => !Number.isNaN(Date.parse(v)), {
          message: "must be an ISO-8601 date or date-time",
        })
        .optional()
        .describe(
          "Only research content dated on or after this ISO-8601 date (inclusive). Filters by publish/modify date, falling back to fetch time.",
        ),
      date_to: z
        .string()
        .min(1)
        .max(40)
        .refine((v) => !Number.isNaN(Date.parse(v)), {
          message: "must be an ISO-8601 date or date-time",
        })
        .optional()
        .describe("Only research content dated on or before this ISO-8601 date (inclusive)."),
      tags: z
        .array(TagKeySchema)
        .min(1)
        .max(16)
        .optional()
        .describe(
          "Restrict to content carrying ANY of these tag keys (controlled vocabulary). Matches tags on the document or its source; narrows within the tool's configured tag slice when one is set.",
        ),
      formats: z
        .array(z.enum(FORMAT_FAMILY_VALUES))
        .min(1)
        .optional()
        .describe(
          'Restrict to document formats, e.g. ["pdf"] for forms and official documents. Families map to concrete MIME types server-side.',
        ),
      metadata: MetadataFilterSchema.optional().describe(
        'Key/value filter over document metadata supplied at ingest, e.g. {"department": "miljö"}. ALL pairs must match.',
      ),
    })
    .optional()
    .describe("Optional metadata filters applied before ranking."),
});

/**
 * Effective page-type filter: the operator config is the ceiling, the
 * caller filter narrows within it. A caller filter fully outside the
 * ceiling is ignored (ceiling wins) — same rule as `search_knowledge`.
 */
function narrowTypes(
  ceiling: PageType[] | undefined,
  requested: PageType[] | undefined,
): PageType[] | undefined {
  if (!requested) return ceiling;
  if (!ceiling) return requested;
  const narrowed = requested.filter((t) => ceiling.includes(t));
  return narrowed.length > 0 ? narrowed : ceiling;
}

/**
 * Build a best-effort progress emitter from the request's `extra`. Returns
 * `undefined` when the client sent no `progressToken` — the loop then runs
 * without emitting. Notifications are fire-and-forget; a transport error
 * never affects the result.
 */
function progressEmitterFor(
  extra: RequestHandlerExtra<ServerRequest, ServerNotification>,
): DeepRetrieveProgress | undefined {
  const progressToken = extra._meta?.progressToken;
  if (progressToken === undefined) return undefined;
  return (message, progress, total) => {
    void extra
      .sendNotification({
        method: "notifications/progress",
        params: { progressToken, progress, total, message },
      })
      .catch(() => {
        // best-effort: degrade silently if the client can't receive it
      });
  };
}

export type BuildDeepRetrieveArgs = {
  toolName: string;
  config: DeepRetrieveConfig;
  title?: string;
  description?: string;
  /** Corpus scope line appended to the DEFAULT description ("" under an operator override). */
  scopeSuffix?: string;
  ctx: ToolContext;
  graphDeps?: DeepRetrieveGraphDeps;
  /** Test-injection seam for the reranker (used when `config.rerankModelId` is set). */
  rerankDeps?: RerankDeps;
};

/** Candidate over-fetch + ceiling when reranking the deep-retrieve result. */
const RERANK_POOL_FACTOR = 3;
const RERANK_POOL_CEILING = 30;

export function buildDeepRetrieveTool(args: BuildDeepRetrieveArgs): ToolDefinition {
  const meta = TOOL_KIND_METADATA[DEEP_RETRIEVE_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = (args.description ?? DEFAULT_DESCRIPTION) + (args.scopeSuffix ?? "");
  const annotations = meta.defaultAnnotations;
  const inputSchema = DeepRetrieveInputSchema.shape;
  return {
    name: args.toolName,
    title,
    description,
    annotations,
    inputSchema,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { title, description, inputSchema, annotations },
        async ({ query, top_k, filters }, extra) => {
          const topK = top_k ?? DEFAULT_TOP_K;
          const attribution = {
            mcpServerId: args.ctx.mcpServerId,
            mcpSessionId: typeof extra?.sessionId === "string" ? extra.sessionId : null,
            toolName: args.toolName,
            apiKeyId: args.ctx.apiKeyId,
          };
          // When reranking, let the loop return a larger pool, then rerank it
          // down to top_k for the final, relevance-ordered result.
          const reranking = !!args.config.rerankModelId;
          const poolK = reranking ? Math.min(topK * RERANK_POOL_FACTOR, RERANK_POOL_CEILING) : topK;
          const hits = await runDeepRetrieve(
            {
              query,
              collectionIds: args.config.collectionIds,
              completionModelId: args.config.completionModelId,
              topK: poolK,
              maxHops: args.config.maxHops,
              types: narrowTypes(args.config.types, filters?.types),
              dateFrom: filters?.date_from,
              dateTo: filters?.date_to,
              tags: filters?.tags,
              tagCeiling: args.config.tags,
              formats: filters?.formats,
              metadata: filters?.metadata,
              attribution,
            },
            args.graphDeps,
            progressEmitterFor(extra),
          );
          const finalHits = reranking
            ? await rerankHits(
                { rerankModelId: args.config.rerankModelId!, query, hits, topN: topK, attribution },
                args.rerankDeps,
              )
            : hits;
          return formatSearchKnowledgeResponse(finalHits);
        },
      );
    },
  };
}

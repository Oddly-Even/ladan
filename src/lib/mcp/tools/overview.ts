/**
 * `overview` tool kind — corpus-level synthesis ("lägesbild").
 *
 * Where `search_knowledge` / `deep_retrieve` return passages and the client
 * model writes the answer, `overview` returns a finished, cited synthesis drawn
 * across many sources — for "give me the overall picture of X" questions that no
 * single chunk answers. It wraps the overview LangGraph
 * (`src/lib/llm/graphs/overview.ts`): broad retrieve → per-source map → grounded
 * reduce, with optional reranking of the retrieved pool.
 *
 * The map + synthesis run on the operator-configured completion model (config
 * `completionModelId`). Like `deep_retrieve` it's opt-in, slower, and more
 * costly than a search — the tool description steers the LLM to reserve it for
 * genuine overview questions — and it emits best-effort `notifications/progress`
 * ("retrieving… reading… synthesizing") while it runs.
 *
 * Wire shape mirrors `qa`: the synthesis prose is one `text` block, with
 * `structuredContent` carrying `{ answer, citations, source_count }` for
 * programmatic consumers.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { RequestHandlerExtra } from "@modelcontextprotocol/sdk/shared/protocol.js";
import type { ServerRequest, ServerNotification } from "@modelcontextprotocol/sdk/types.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import { CITATIONS_PANEL_RESOURCE_URI, registerCitationsPanelApp } from "./result-apps";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { PageType } from "@/lib/db/chunk-embedding-tables";
import {
  runOverview,
  type OverviewGraphDeps,
  type OverviewProgress,
} from "@/lib/llm/graphs/overview";
import { rerankHits, type RerankDeps } from "@/lib/mcp/rerank-service";
import { recordQuerySignal, type RetrievedSource } from "@/lib/analytics/query-signal";
import { createGroundednessScorer } from "@/lib/llm/groundedness";

export const OVERVIEW_KIND = "overview" as const;

/** Source-type literals shared by the operator config and caller `filters`. */
const PAGE_TYPE_VALUES = [
  "e_service",
  "web_page",
  "file",
  "document",
  "feed_entry",
  "curated",
] as const satisfies readonly PageType[];

export const OverviewConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
  /** completion_model.id used for the per-source map + the synthesis reduce. */
  completionModelId: z.uuid(),
  /** Operator-fixed page-type ceiling (caps the caller's `filters.types`). */
  types: z.array(z.enum(PAGE_TYPE_VALUES)).min(1).optional(),
  /** Operator-pinned content-tag slice (ANY-of) — same semantics as `search_knowledge`. */
  tags: z
    .array(
      z
        .string()
        .min(1)
        .max(60)
        .regex(/^[a-z0-9][a-z0-9-]*$/),
    )
    .min(1)
    .optional(),
  /** Optional rerank model. When set, the retrieved pool is reranked down to top_k before synthesis. */
  rerankModelId: z.uuid().optional(),
  /**
   * Optional groundedness model. When set, the synthesized answer is scored 0..1
   * for how well its claims are supported by the cited sources, and the score
   * (plus unsupported claims / contradictions) rides in `structuredContent`.
   */
  groundednessModelId: z.uuid().optional(),
  /**
   * Fraction of answers to score for groundedness, 0..1 (default 1 = every
   * answer). Lets an operator cap the extra LLM cost by sampling, e.g. 0.2 to
   * score one in five. Ignored when `groundednessModelId` is unset.
   */
  groundednessSampleRate: z.number().min(0).max(1).optional(),
});
export type OverviewConfig = z.infer<typeof OverviewConfigSchema>;

/** Default number of sources synthesized when the caller omits `top_k`. */
const DEFAULT_TOP_K = 8;
/** Candidate over-fetch + ceiling when a reranker narrows the source pool. */
const RERANK_POOL_FACTOR = 3;
const RERANK_POOL_CEILING = 24;

const DEFAULT_DESCRIPTION =
  "Build a concise, cited situational overview ('lägesbild') of a topic by synthesizing across many sources in this knowledge base — for 'give me the overall picture of X' questions that no single passage answers. Returns FINISHED prose with inline [n] citations, not passages. Slower and more costly than a search (it reads and summarizes many sources), so use it for genuine overview/synthesis questions; for a specific fact use search_knowledge, and to enumerate or count documents use browse_documents. Optionally bound by date to get 'the picture on X over <period>'. The answer is a text block; structuredContent carries the citations.";

export const OverviewInputSchema = z.object({
  query: z
    .string()
    .min(1)
    .max(512)
    .describe("The topic to build an overview of, in natural language."),
  top_k: z
    .number()
    .int()
    .min(1)
    .max(20)
    .optional()
    .describe(
      "How many sources to synthesize across (1-20, default 8). More sources = broader but slower.",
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
      date_from: z
        .string()
        .min(1)
        .max(40)
        .refine((v) => !Number.isNaN(Date.parse(v)), {
          message: "must be an ISO-8601 date or date-time",
        })
        .optional()
        .describe(
          "Only synthesize content dated on or after this ISO-8601 date (inclusive). Filters by publish/modify date, falling back to fetch time.",
        ),
      date_to: z
        .string()
        .min(1)
        .max(40)
        .refine((v) => !Number.isNaN(Date.parse(v)), {
          message: "must be an ISO-8601 date or date-time",
        })
        .optional()
        .describe("Only synthesize content dated on or before this ISO-8601 date (inclusive)."),
    })
    .optional()
    .describe("Optional metadata filters applied before synthesis."),
});

const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

/**
 * Effective page-type filter: the operator config is the ceiling, the caller
 * filter narrows within it. A caller filter fully outside the ceiling is ignored
 * (ceiling wins) — same rule as `search_knowledge` / `deep_retrieve`.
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
 * Best-effort progress emitter from the request's `extra`. Returns `undefined`
 * when the client sent no `progressToken`. Notifications are fire-and-forget — a
 * transport error never affects the result. (Same shape as `deep_retrieve`.)
 */
function progressEmitterFor(
  extra: RequestHandlerExtra<ServerRequest, ServerNotification>,
): OverviewProgress | undefined {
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

export type BuildOverviewArgs = {
  toolName: string;
  config: OverviewConfig;
  title?: string;
  description?: string;
  /** Corpus scope line appended to the DEFAULT description ("" under an operator override). */
  scopeSuffix?: string;
  ctx: ToolContext;
  graphDeps?: OverviewGraphDeps;
  /** Test-injection seam for the reranker (used when `config.rerankModelId` is set). */
  rerankDeps?: RerankDeps;
  /**
   * Opt-in (`resultUi` runtime policy): attach the shared citations-panel MCP
   * App. Only the `_meta.ui.resourceUri` advertisement and the `ui://`
   * resource are gated — text and `structuredContent` are emitted regardless.
   */
  resultUi?: boolean;
};

export function buildOverviewTool(args: BuildOverviewArgs): ToolDefinition {
  const title = args.title ?? "Topic overview";
  const description = (args.description ?? DEFAULT_DESCRIPTION) + (args.scopeSuffix ?? "");
  const inputSchema = OverviewInputSchema.shape;
  return {
    name: args.toolName,
    title,
    description,
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema,
    register(server: McpServer) {
      if (args.resultUi) registerCitationsPanelApp(server);
      server.registerTool(
        args.toolName,
        {
          title,
          description,
          inputSchema,
          annotations: READ_ONLY_ANNOTATIONS,
          ...(args.resultUi
            ? { _meta: { ui: { resourceUri: CITATIONS_PANEL_RESOURCE_URI } } }
            : {}),
        },
        async ({ query, top_k, filters }, extra) => {
          const topK = top_k ?? DEFAULT_TOP_K;
          const mcpSessionId = typeof extra?.sessionId === "string" ? extra.sessionId : null;
          // Captured for the query_signal row recorded in `finally`.
          let hitCount = 0;
          let groundednessScore: number | null = null;
          let retrieved: RetrievedSource[] | null = null;
          let outcome: "ok" | "error" = "ok";
          try {
            const attribution = {
              mcpServerId: args.ctx.mcpServerId,
              mcpSessionId,
              toolName: args.toolName,
              apiKeyId: args.ctx.apiKeyId,
            };
            // Optional groundedness scorer, mirroring the rerank knob: created
            // only when the operator set a model AND this answer is sampled,
            // injected as a graph closure. Sampling caps the extra LLM cost.
            const shouldScore =
              !!args.config.groundednessModelId &&
              Math.random() < (args.config.groundednessSampleRate ?? 1);
            const scorer = shouldScore
              ? await createGroundednessScorer(
                  args.config.groundednessModelId!,
                  attribution,
                  "overview-groundedness",
                  args.graphDeps?.buildChatModel,
                )
              : undefined;
            const reranking = !!args.config.rerankModelId;
            // When reranking, over-fetch a larger pool and narrow to top_k inside
            // the graph (before the expensive per-source map). Otherwise the pool
            // IS top_k.
            const poolK = reranking
              ? Math.min(topK * RERANK_POOL_FACTOR, RERANK_POOL_CEILING)
              : topK;
            const graphDeps: OverviewGraphDeps = {
              ...args.graphDeps,
              ...(reranking
                ? {
                    rerank: (hits, topN) =>
                      rerankHits(
                        {
                          rerankModelId: args.config.rerankModelId!,
                          query,
                          hits,
                          topN,
                          attribution,
                        },
                        args.rerankDeps,
                      ),
                  }
                : {}),
              ...(scorer ? { scoreGroundedness: (i) => scorer.score(i) } : {}),
            };
            const result = await runOverview(
              {
                query,
                collectionIds: args.config.collectionIds,
                completionModelId: args.config.completionModelId,
                topK,
                poolK,
                types: narrowTypes(args.config.types, filters?.types),
                tagCeiling: args.config.tags,
                dateFrom: filters?.date_from,
                dateTo: filters?.date_to,
                attribution,
              },
              graphDeps,
              progressEmitterFor(extra),
            );
            hitCount = result.sourceCount;
            groundednessScore = result.groundedness?.score ?? null;
            retrieved = result.retrieved;
            return {
              content: [{ type: "text", text: result.answer }],
              structuredContent: {
                answer: result.answer,
                citations: result.citations,
                source_count: result.sourceCount,
                ...(result.groundedness ? { groundedness: result.groundedness } : {}),
              },
            };
          } catch (err) {
            outcome = "error";
            throw err;
          } finally {
            // Synthesis tools have no single dense score; topScore stays null.
            await recordQuerySignal({
              toolKind: OVERVIEW_KIND,
              toolName: args.toolName,
              query,
              mcpServerId: args.ctx.mcpServerId,
              mcpSessionId,
              apiKeyId: args.ctx.apiKeyId ?? null,
              collectionId: args.config.collectionIds[0] ?? null,
              hitCount,
              groundedness: groundednessScore,
              retrieved,
              result: outcome,
            });
          }
        },
      );
    },
  };
}

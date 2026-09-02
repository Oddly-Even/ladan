/**
 * `research` (kind `deep_research`) tool — the deepest retrieval strategy.
 *
 * Where `search_knowledge` / `deep_retrieve` return passages and `overview`
 * synthesizes one "lägesbild", `research` produces a structured, multi-section
 * CITED REPORT: it plans sub-questions, runs a `deep_retrieve` loop for each, and
 * synthesizes the deduped sources into prose with [n] citations. It wraps the
 * deep-research LangGraph (`src/lib/llm/graphs/deep-research.ts`).
 *
 * All LLM work runs on the operator-configured completion model (config
 * `completionModelId`) — planning, each sub-question's deep_retrieve judge, and
 * the final synthesis. It is the most expensive tool per call (a deep_retrieve
 * loop per sub-question plus two report-level calls), so it is opt-in, and the
 * tool description steers the LLM to reserve it for genuine research questions.
 * It emits best-effort `notifications/progress` ("planning… investigating…
 * writing…") while it runs.
 *
 * Wire shape mirrors `overview`: the report prose is one `text` block, with
 * `structuredContent` carrying `{ answer, citations, source_count, sub_questions }`.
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
import { FORMAT_FAMILY_VALUES } from "@/lib/mcp/format-families";
import {
  runDeepResearch,
  type DeepResearchGraphDeps,
  type DeepResearchProgress,
} from "@/lib/llm/graphs/deep-research";
import { recordQuerySignal, type RetrievedSource } from "@/lib/analytics/query-signal";
import { createGroundednessScorer } from "@/lib/llm/groundedness";

export const DEEP_RESEARCH_KIND = "deep_research" as const;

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

export const DeepResearchConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
  /** completion_model.id used for planning, each inner deep_retrieve judge, and synthesis. */
  completionModelId: z.uuid(),
  /** Operator-fixed page-type ceiling (caps the caller's `filters.types`). */
  types: z.array(z.enum(PAGE_TYPE_VALUES)).min(1).optional(),
  /** Operator-pinned content-tag slice (ANY-of) — same semantics as `search_knowledge`. */
  tags: z.array(TagKeySchema).min(1).optional(),
  /**
   * Optional groundedness model. When set, the synthesized report is scored 0..1
   * for how well its claims are supported by the cited sources, and the score
   * (plus unsupported claims / contradictions) rides in `structuredContent`.
   */
  groundednessModelId: z.uuid().optional(),
  /**
   * Fraction of reports to score for groundedness, 0..1 (default 1 = every
   * report). Lets an operator cap the extra LLM cost by sampling. Ignored when
   * `groundednessModelId` is unset.
   */
  groundednessSampleRate: z.number().min(0).max(1).optional(),
});
export type DeepResearchConfig = z.infer<typeof DeepResearchConfigSchema>;

/** Defaults applied when the caller omits them. */
const DEFAULT_MAX_SUB_QUESTIONS = 3;
const DEFAULT_PER_QUESTION_TOP_K = 6;
const DEFAULT_MAX_HOPS_PER_QUESTION = 2;

const DEFAULT_DESCRIPTION =
  "Produce a structured, cited research report on a question by planning sub-questions, deep-retrieving evidence for each, and synthesizing across all of it. Returns a FINISHED multi-section report with inline [n] citations, not passages. This is the deepest and most expensive strategy — it runs several multi-hop retrievals plus synthesis — so reserve it for genuine research questions that span multiple angles; for a specific fact use search_knowledge, for a single 'overall picture' use overview. The report is a text block; structuredContent carries the citations and the sub-questions explored.";

export const DeepResearchInputSchema = z.object({
  query: z.string().min(1).max(512).describe("The research question, in natural language."),
  max_sub_questions: z
    .number()
    .int()
    .min(1)
    .max(5)
    .optional()
    .describe(
      "How many sub-questions to break the question into (1-5, default 3). More = broader but slower.",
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
          "Restrict every inner search to content carrying ANY of these tag keys (controlled vocabulary). Matches tags on the document or its source; narrows within the tool's configured tag slice.",
        ),
      formats: z
        .array(z.enum(FORMAT_FAMILY_VALUES))
        .min(1)
        .optional()
        .describe(
          'Restrict every inner search to these document formats, e.g. ["pdf"]. Families map to concrete MIME types server-side.',
        ),
      metadata: MetadataFilterSchema.optional().describe(
        "Key/value filter over document metadata supplied at ingest. ALL pairs must match.",
      ),
    })
    .optional()
    .describe("Optional metadata filters applied to every inner search."),
});

const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

/**
 * Effective page-type filter: operator config is the ceiling, caller filter
 * narrows within it (ceiling wins if the filter lands fully outside) — same rule
 * as `search_knowledge` / `deep_retrieve` / `overview`.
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
 * when the client sent no `progressToken`. Notifications are fire-and-forget.
 * (Same shape as `deep_retrieve` / `overview`.)
 */
function progressEmitterFor(
  extra: RequestHandlerExtra<ServerRequest, ServerNotification>,
): DeepResearchProgress | undefined {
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

export type BuildDeepResearchArgs = {
  toolName: string;
  config: DeepResearchConfig;
  title?: string;
  description?: string;
  /** Corpus scope line appended to the DEFAULT description ("" under an operator override). */
  scopeSuffix?: string;
  ctx: ToolContext;
  graphDeps?: DeepResearchGraphDeps;
  /**
   * Opt-in (`resultUi` runtime policy): attach the shared citations-panel MCP
   * App. Only the `_meta.ui.resourceUri` advertisement and the `ui://`
   * resource are gated — text and `structuredContent` are emitted regardless.
   */
  resultUi?: boolean;
};

export function buildDeepResearchTool(args: BuildDeepResearchArgs): ToolDefinition {
  const title = args.title ?? "Deep research";
  const description = (args.description ?? DEFAULT_DESCRIPTION) + (args.scopeSuffix ?? "");
  const inputSchema = DeepResearchInputSchema.shape;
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
        async ({ query, max_sub_questions, filters }, extra) => {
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
            // Optional groundedness scorer, mirroring the rerank knob. Created
            // only when a model is set AND this report is sampled (cost cap).
            const shouldScore =
              !!args.config.groundednessModelId &&
              Math.random() < (args.config.groundednessSampleRate ?? 1);
            const scorer = shouldScore
              ? await createGroundednessScorer(
                  args.config.groundednessModelId!,
                  attribution,
                  "deep-research-groundedness",
                  args.graphDeps?.buildChatModel,
                )
              : undefined;
            const graphDeps: DeepResearchGraphDeps = {
              ...args.graphDeps,
              ...(scorer ? { scoreGroundedness: (i) => scorer.score(i) } : {}),
            };
            const result = await runDeepResearch(
              {
                query,
                collectionIds: args.config.collectionIds,
                completionModelId: args.config.completionModelId,
                maxSubQuestions: max_sub_questions ?? DEFAULT_MAX_SUB_QUESTIONS,
                perQuestionTopK: DEFAULT_PER_QUESTION_TOP_K,
                maxHopsPerQuestion: DEFAULT_MAX_HOPS_PER_QUESTION,
                types: narrowTypes(args.config.types, filters?.types),
                dateFrom: filters?.date_from,
                dateTo: filters?.date_to,
                tags: filters?.tags,
                tagCeiling: args.config.tags,
                formats: filters?.formats,
                metadata: filters?.metadata,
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
                sub_questions: result.subQuestions,
                ...(result.groundedness ? { groundedness: result.groundedness } : {}),
              },
            };
          } catch (err) {
            outcome = "error";
            throw err;
          } finally {
            // Synthesis tools have no single dense score; topScore stays null.
            await recordQuerySignal({
              toolKind: DEEP_RESEARCH_KIND,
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

/**
 * `estimate_cost` tool kind — dry-run price tag for the retrieval ladder.
 * Before reaching for an expensive strategy (deep_retrieve → overview →
 * research), the model can ask what one invocation is likely to cost, priced
 * from this deployment's own `usage_event` history (see
 * `src/lib/usage/estimate.ts`). An agent that can see the price tag
 * self-budgets; one that can't recurses into the most expensive tool blind.
 *
 * Read-only, no LLM call, one aggregate query. Estimates are heuristic
 * (phase plans model loops at their defaults) and the envelope says how much
 * history backs them — a phase with no samples estimates `null`, never a
 * guess.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolAnnotations } from "@modelcontextprotocol/sdk/types.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import { ESTIMATABLE_TOOLS, estimateToolCost } from "@/lib/usage/estimate";

export const ESTIMATE_COST_KIND = "estimate_cost";

const DEFAULT_DESCRIPTION =
  "Estimate what ONE call to a retrieval/synthesis tool is likely to cost, priced from this deployment's own usage history — use it to pick the cheapest strategy that answers the question (search_knowledge < deep_retrieve < overview < deep_research). Returns the per-phase plan (LLM/embedding calls one invocation makes), each phase's historical average cost, and the total with its currency. Phases with no usage history estimate null — more history, better estimates. Read-only and instant: no LLM call is made.";

export const EstimateCostInputSchema = z.object({
  tool: z
    .enum(ESTIMATABLE_TOOLS)
    .describe(
      "The tool to price: search_knowledge, deep_retrieve, overview, deep_research, or qa.",
    ),
  top_k: z
    .number()
    .int()
    .min(1)
    .max(25)
    .optional()
    .describe("overview only: sources summarized in the map phase (default 8)."),
  max_sub_questions: z
    .number()
    .int()
    .min(1)
    .max(5)
    .optional()
    .describe("deep_research only: planned sub-questions (default 3)."),
  max_hops: z
    .number()
    .int()
    .min(1)
    .max(5)
    .optional()
    .describe("deep_retrieve / deep_research: retrieve→grade rounds per question (default 2)."),
});

const READ_ONLY_ANNOTATIONS: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
};

export type BuildEstimateCostArgs = {
  toolName: string;
  title?: string;
  description?: string;
};

export function buildEstimateCostTool(args: BuildEstimateCostArgs): ToolDefinition {
  const title = args.title ?? "Estimate tool cost";
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const inputSchema = EstimateCostInputSchema.shape;
  return {
    name: args.toolName,
    title,
    description,
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { title, description, inputSchema, annotations: READ_ONLY_ANNOTATIONS },
        async ({ tool, top_k, max_sub_questions, max_hops }) => {
          const estimate = await estimateToolCost(tool, {
            topK: top_k,
            maxSubQuestions: max_sub_questions,
            maxHops: max_hops,
          });
          return { content: [{ type: "text", text: JSON.stringify(estimate) }] };
        },
      );
    },
  };
}

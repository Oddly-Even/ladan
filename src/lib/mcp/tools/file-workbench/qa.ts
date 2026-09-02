/**
 * `file_workbench_qa` tool. Wraps the qa LangGraph with the MCP-specific
 * concerns: input validation, session-scope authorization on the file ids,
 * and a JSON-encoded response.
 *
 * Builder accepts both `ToolContext` (built once per HTTP request) and an
 * optional `graphDeps` for test injection.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import { CITATIONS_PANEL_RESOURCE_URI, registerCitationsPanelApp } from "../result-apps";
import type { ToolContext } from "@/lib/mcp/templates/types";
import { runQa, type QaGraphDeps } from "@/lib/llm/graphs/qa";
import { imageRefsToResourceLinks } from "@/lib/mcp/image-links";
import { recordQuerySignal, type RetrievedSource } from "@/lib/analytics/query-signal";
import { createGroundednessScorer } from "@/lib/llm/groundedness";
import { assertWorkspaceOwnsFiles, FileWorkbenchAuthError } from "../session-files/authorize";
import { resolveWorkspaceForCall, WorkspaceIdInputSchema } from "../session-files/workspace";
import { assertNoTabularFiles } from "./tabular-authorize";
import { assertNoUntranscribedAudio } from "../audio/audio-authorize";
import { FileRefSchema, parseFileRef } from "../session-files/file-ref";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const FILE_WORKBENCH_QA_KIND = "file_workbench_qa" as const;

export const QaConfigSchema = z.object({
  pinnedCollectionIds: z.array(z.uuid()).default([]),
  embeddingModelId: z.uuid(),
  completionModelId: z.uuid(),
  /**
   * Optional groundedness model. When set, the answer is scored 0..1 for how
   * well its claims are supported by the cited passages, and the score (plus
   * unsupported claims / contradictions) rides in `structuredContent`.
   */
  groundednessModelId: z.uuid().optional(),
  /**
   * Fraction of answers to score for groundedness, 0..1 (default 1 = every
   * answer). Lets an operator cap the extra LLM cost by sampling. Ignored when
   * `groundednessModelId` is unset.
   */
  groundednessSampleRate: z.number().min(0).max(1).optional(),
});
export type QaConfig = z.infer<typeof QaConfigSchema>;

const DEFAULT_DESCRIPTION =
  "Ask a question against uploaded files (referenced by file_id) and the server's pinned collections. Returns a grounded answer with numbered citations; figures from the cited passages are attached as image links.";

export const QaInputSchema = z.object({
  question: z.string().min(1).max(2000).describe("The user's question (1-2000 chars)."),
  file_ids: z
    .array(FileRefSchema)
    .min(1)
    .max(20)
    .describe(
      "file_ids from ingest_urls / list_files. Each one is the composite '{name}#{uuid}' — pass it verbatim.",
    ),
  top_k: z
    .number()
    .int()
    .min(1)
    .max(25)
    .default(8)
    .describe("Number of source passages to retrieve before synthesis (1-25, default 8)."),
  workspace_id: WorkspaceIdInputSchema,
});

export type BuildFileWorkbenchQaArgs = {
  toolName: string;
  config: QaConfig;
  title?: string;
  description?: string;
  /** Server-scope suffix appended to the description (disambiguates co-located servers). */
  scopeSuffix?: string;
  ctx: ToolContext;
  graphDeps?: QaGraphDeps;
  /** When true, qa over host-scoped files (no session required). */
  skipSessionCheck?: boolean;
  /**
   * Opt-in (`resultUi` runtime policy): attach the shared citations-panel MCP
   * App. Only the `_meta.ui.resourceUri` advertisement and the `ui://`
   * resource are gated — text and `structuredContent` are emitted regardless.
   */
  resultUi?: boolean;
};

export function buildFileWorkbenchQaTool(args: BuildFileWorkbenchQaArgs): ToolDefinition {
  const meta = TOOL_KIND_METADATA[FILE_WORKBENCH_QA_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = (args.description ?? DEFAULT_DESCRIPTION) + (args.scopeSuffix ?? "");
  const annotations = meta.defaultAnnotations;
  const inputSchema = QaInputSchema.shape;
  return {
    name: args.toolName,
    title,
    description,
    annotations,
    inputSchema,
    register(server: McpServer) {
      if (args.resultUi) registerCitationsPanelApp(server);
      server.registerTool(
        args.toolName,
        {
          title,
          description,
          inputSchema,
          annotations,
          ...(args.resultUi
            ? { _meta: { ui: { resourceUri: CITATIONS_PANEL_RESOURCE_URI } } }
            : {}),
        },
        async (input, extra) => {
          const mcpSessionId = typeof extra?.sessionId === "string" ? extra.sessionId : null;
          // Captured for the query_signal row recorded in `finally`.
          let hitCount = 0;
          let groundednessScore: number | null = null;
          let retrieved: RetrievedSource[] | null = null;
          let outcome: "ok" | "error" = "ok";
          try {
            const workspaceId = await resolveWorkspaceForCall({
              requested: input.workspace_id,
              extra,
              ctx: args.ctx,
              skipSessionCheck: args.skipSessionCheck,
            });
            const refs = input.file_ids.map(parseFileRef);
            await assertWorkspaceOwnsFiles(
              refs,
              args.ctx.mcpServerId,
              workspaceId,
              args.ctx.mcpServerSlug,
            );
            await assertNoTabularFiles(refs, args.ctx.mcpServerId, workspaceId);
            await assertNoUntranscribedAudio(refs, args.ctx.mcpServerId, workspaceId);
            const attribution = {
              mcpServerId: args.ctx.mcpServerId,
              mcpSessionId,
              toolName: args.toolName,
              apiKeyId: args.ctx.apiKeyId,
            };
            // Optional groundedness scorer, mirroring the rerank knob. Created
            // only when a model is set AND this answer is sampled (cost cap).
            const shouldScore =
              !!args.config.groundednessModelId &&
              Math.random() < (args.config.groundednessSampleRate ?? 1);
            const scorer = shouldScore
              ? await createGroundednessScorer(
                  args.config.groundednessModelId!,
                  attribution,
                  "qa-groundedness",
                  args.graphDeps?.buildChatModel,
                )
              : undefined;
            const result = await runQa(
              {
                question: input.question,
                fileIds: refs.map((r) => r.uuid),
                pinnedCollectionIds: args.config.pinnedCollectionIds,
                embeddingModelId: args.config.embeddingModelId,
                completionModelId: args.config.completionModelId,
                topK: input.top_k,
                attribution,
              },
              {
                ...args.graphDeps,
                ...(scorer ? { scoreGroundedness: (i) => scorer.score(i) } : {}),
              },
            );
            hitCount = result.citations.length;
            groundednessScore = result.groundedness?.score ?? null;
            retrieved = result.retrieved;
            // Standard MCP shape: the answer prose is a `text` block; figures
            // from the cited passages follow as typed `resource_link` image
            // blocks (audience-gated, deduped by URL) — the reliable channel for
            // hosts to render images. `structuredContent` mirrors both for
            // programmatic consumers.
            return {
              content: [
                { type: "text", text: result.answer },
                ...imageRefsToResourceLinks(result.citations.flatMap((c) => c.images)),
              ],
              structuredContent: {
                answer: result.answer,
                citations: result.citations,
                ...(workspaceId ? { workspace_id: workspaceId } : {}),
                ...(result.groundedness ? { groundedness: result.groundedness } : {}),
              },
            };
          } catch (err) {
            outcome = "error";
            if (err instanceof FileWorkbenchAuthError) {
              return {
                content: [{ type: "text", text: err.message }],
                isError: true,
              };
            }
            throw err;
          } finally {
            await recordQuerySignal({
              toolKind: FILE_WORKBENCH_QA_KIND,
              toolName: args.toolName,
              query: input.question,
              mcpServerId: args.ctx.mcpServerId,
              mcpSessionId,
              apiKeyId: args.ctx.apiKeyId ?? null,
              collectionId: args.config.pinnedCollectionIds[0] ?? null,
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

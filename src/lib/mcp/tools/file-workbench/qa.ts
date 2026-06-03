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
import type { ToolContext } from "@/lib/mcp/templates/types";
import { runQa, type QaGraphDeps } from "@/lib/llm/graphs/qa";
import { imageRefsToResourceLinks } from "@/lib/mcp/image-links";
import { assertSessionId, assertSessionOwnsFiles, FileWorkbenchAuthError } from "./authorize";
import { assertNoTabularFiles } from "./tabular-authorize";
import { FileRefSchema, parseFileRef } from "./file-ref";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const FILE_WORKBENCH_QA_KIND = "file_workbench_qa" as const;

export const QaConfigSchema = z.object({
  pinnedCollectionIds: z.array(z.uuid()).default([]),
  embeddingModelId: z.uuid(),
  completionModelId: z.uuid(),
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
      server.registerTool(
        args.toolName,
        { title, description, inputSchema, annotations },
        async (input, extra) => {
          try {
            const sessionId = args.skipSessionCheck ? undefined : assertSessionId(extra?.sessionId);
            const refs = input.file_ids.map(parseFileRef);
            await assertSessionOwnsFiles(
              refs,
              args.ctx.mcpServerId,
              sessionId,
              args.ctx.mcpServerSlug,
            );
            await assertNoTabularFiles(refs, args.ctx.mcpServerId, sessionId);
            const result = await runQa(
              {
                question: input.question,
                fileIds: refs.map((r) => r.uuid),
                pinnedCollectionIds: args.config.pinnedCollectionIds,
                embeddingModelId: args.config.embeddingModelId,
                completionModelId: args.config.completionModelId,
                topK: input.top_k,
                attribution: {
                  mcpServerId: args.ctx.mcpServerId,
                  mcpSessionId: sessionId,
                  toolName: args.toolName,
                },
              },
              args.graphDeps,
            );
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
              structuredContent: { answer: result.answer, citations: result.citations },
            };
          } catch (err) {
            if (err instanceof FileWorkbenchAuthError) {
              return {
                content: [{ type: "text", text: err.message }],
                isError: true,
              };
            }
            throw err;
          }
        },
      );
    },
  };
}

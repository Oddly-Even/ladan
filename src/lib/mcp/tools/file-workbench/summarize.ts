/**
 * `file_workbench_summarize` tool. Wraps the summarize LangGraph
 * (map-reduce) with MCP-specific concerns: input validation, session-scope
 * authorization on the single file id, and a JSON response.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import {
  runSummarize,
  type SummarizeGraphDeps,
  type SummarizeStyle,
} from "@/lib/llm/graphs/summarize";
import { assertSessionId, assertSessionOwnsFiles, FileWorkbenchAuthError } from "./authorize";
import { assertNoTabularFiles } from "./tabular-authorize";
import { FileRefSchema, parseFileRef } from "./file-ref";

export const FILE_WORKBENCH_SUMMARIZE_KIND = "file_workbench_summarize" as const;

export const SummarizeConfigSchema = z.object({
  completionModelId: z.uuid(),
});
export type SummarizeConfig = z.infer<typeof SummarizeConfigSchema>;

const DEFAULT_DESCRIPTION =
  "Summarize a single uploaded file via map-reduce. Pass the composite file_id from ingest_urls / list_files. Choose a style: executive | bullets | section_by_section.";

const STYLES: readonly SummarizeStyle[] = ["executive", "bullets", "section_by_section"];

export const SummarizeInputSchema = z.object({
  file_id: FileRefSchema.describe(
    "file_id from ingest_urls / list_files. Composite '{name}#{uuid}' — pass it verbatim.",
  ),
  style: z
    .enum(STYLES)
    .default("executive")
    .describe("Output shape — executive (default), bullets, or section_by_section."),
});

export type BuildFileWorkbenchSummarizeArgs = {
  toolName: string;
  config: SummarizeConfig;
  description?: string;
  ctx: ToolContext;
  graphDeps?: SummarizeGraphDeps;
};

export function buildFileWorkbenchSummarizeTool(
  args: BuildFileWorkbenchSummarizeArgs,
): ToolDefinition {
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const inputSchema = SummarizeInputSchema.shape;
  return {
    name: args.toolName,
    description,
    inputSchema,
    register(server: McpServer) {
      server.registerTool(args.toolName, { description, inputSchema }, async (input, extra) => {
        try {
          const sessionId = assertSessionId(extra?.sessionId);
          const ref = parseFileRef(input.file_id);
          await assertSessionOwnsFiles([ref], args.ctx.mcpServerId, sessionId);
          await assertNoTabularFiles([ref], args.ctx.mcpServerId, sessionId);
          const result = await runSummarize(
            {
              fileId: ref.uuid,
              completionModelId: args.config.completionModelId,
              style: input.style,
              attribution: {
                mcpServerId: args.ctx.mcpServerId,
                mcpSessionId: sessionId,
                toolName: args.toolName,
                uploadedFileId: ref.uuid,
              },
            },
            args.graphDeps,
          );
          // Surface the filename alongside the summary so the LLM's reply
          // can reference the original file naturally.
          return {
            content: [{ type: "text", text: JSON.stringify({ ...result, name: ref.name }) }],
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
      });
    },
  };
}

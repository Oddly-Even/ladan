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

export const FILE_WORKBENCH_SUMMARIZE_KIND = "file_workbench_summarize" as const;

export const SummarizeConfigSchema = z.object({
  completionModelId: z.uuid(),
});
export type SummarizeConfig = z.infer<typeof SummarizeConfigSchema>;

const DEFAULT_DESCRIPTION =
  "Summarize a single uploaded file via map-reduce. Pass the file_id from upload_file. Choose a style: executive | bullets | section_by_section.";

const STYLES: readonly SummarizeStyle[] = ["executive", "bullets", "section_by_section"];

export const SummarizeInputSchema = z.object({
  file_id: z.uuid().describe("file_id returned by upload_file."),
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
          await assertSessionOwnsFiles([input.file_id], args.ctx.mcpServerId, sessionId);
          const result = await runSummarize(
            {
              fileId: input.file_id,
              completionModelId: args.config.completionModelId,
              style: input.style,
            },
            args.graphDeps,
          );
          return { content: [{ type: "text", text: JSON.stringify(result) }] };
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

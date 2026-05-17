/**
 * `file_workbench_delete_file` tool. Removes a single file from the current
 * session's scope before its TTL fires. Cross-session attempts get the
 * same "deleted: false" response as nonexistent ids — no probing.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import { deleteMcpFileScopedToSession } from "@/lib/files/uploaded-files";
import { assertSessionId, FileWorkbenchAuthError } from "./authorize";

export const FILE_WORKBENCH_DELETE_FILE_KIND = "file_workbench_delete_file" as const;

const DEFAULT_DESCRIPTION =
  "Delete a single uploaded file. Only files uploaded in the current chat session can be deleted.";

export const DeleteFileInputSchema = z.object({
  file_id: z.uuid().describe("file_id returned by upload_file."),
});

export type BuildFileWorkbenchDeleteFileArgs = {
  toolName: string;
  description?: string;
  ctx: ToolContext;
};

export function buildFileWorkbenchDeleteFileTool(
  args: BuildFileWorkbenchDeleteFileArgs,
): ToolDefinition {
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const inputSchema = DeleteFileInputSchema.shape;
  return {
    name: args.toolName,
    description,
    inputSchema,
    register(server: McpServer) {
      server.registerTool(args.toolName, { description, inputSchema }, async (input, extra) => {
        try {
          const sessionId = assertSessionId(extra?.sessionId);
          const result = await deleteMcpFileScopedToSession(
            input.file_id,
            args.ctx.mcpServerId,
            sessionId,
          );
          return {
            content: [{ type: "text", text: JSON.stringify(result) }],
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

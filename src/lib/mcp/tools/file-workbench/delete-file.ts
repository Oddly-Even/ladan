/**
 * `file_workbench_delete_file` tool. Removes a single file from the current
 * session's scope before its TTL fires. Cross-session attempts get the
 * same "deleted: false" response as nonexistent ids — no probing.
 */
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import { deleteMcpFileScopedToSession } from "@/lib/files/uploaded-files";
import { assertSessionId, FileWorkbenchAuthError } from "./authorize";
import { FileRefSchema, parseFileRef } from "./file-ref";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const FILE_WORKBENCH_DELETE_FILE_KIND = "file_workbench_delete_file" as const;

const DEFAULT_DESCRIPTION =
  "Delete a single uploaded file. Only files uploaded in the current chat session can be deleted. Pass the composite file_id from ingest_urls / list_files.";

export const DeleteFileInputSchema = z.object({
  file_id: FileRefSchema.describe(
    "file_id from ingest_urls / list_files. Composite '{name}#{uuid}' — pass it verbatim.",
  ),
});

export type BuildFileWorkbenchDeleteFileArgs = {
  toolName: string;
  title?: string;
  description?: string;
  ctx: ToolContext;
  /** When true, operate on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
};

export function buildFileWorkbenchDeleteFileTool(
  args: BuildFileWorkbenchDeleteFileArgs,
): ToolDefinition {
  const meta = TOOL_KIND_METADATA[FILE_WORKBENCH_DELETE_FILE_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const annotations = meta.defaultAnnotations;
  const inputSchema = DeleteFileInputSchema.shape;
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
            const ref = parseFileRef(input.file_id);
            const result = await deleteMcpFileScopedToSession(
              ref.uuid,
              args.ctx.mcpServerId,
              sessionId,
              ref.name,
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
        },
      );
    },
  };
}

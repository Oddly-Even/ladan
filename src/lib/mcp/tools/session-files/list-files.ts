/**
 * `list_files` tool. Returns the calling workspace's
 * (mcpServerId, workspaceId) files. With no resolvable workspace only
 * host-scoped files are listed — workspace files never leak across the
 * conversations sharing a bearer.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import { listMcpFilesForServer, listMcpFilesForWorkspace } from "@/lib/files/uploaded-files";
import { FileWorkbenchAuthError } from "./authorize";
import { resolveWorkspaceForCall, WorkspaceIdInputSchema } from "./workspace";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const LIST_FILES_KIND = "list_files" as const;

const DEFAULT_DESCRIPTION =
  "List files uploaded in the current workspace. Returns each file_id with its name, MIME type, size, status, and expiry, plus the workspace_id to pass to later file tool calls.";

const InputSchema = z.object({ workspace_id: WorkspaceIdInputSchema });

export type BuildFileWorkbenchListFilesArgs = {
  toolName: string;
  title?: string;
  description?: string;
  ctx: ToolContext;
  /** When true, list all host-scoped files for the server (no session filter). */
  skipSessionCheck?: boolean;
};

export function buildFileWorkbenchListFilesTool(
  args: BuildFileWorkbenchListFilesArgs,
): ToolDefinition {
  const meta = TOOL_KIND_METADATA[LIST_FILES_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const annotations = meta.defaultAnnotations;
  return {
    name: args.toolName,
    title,
    description,
    annotations,
    inputSchema: InputSchema.shape,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { title, description, inputSchema: InputSchema.shape, annotations },
        async (input, extra) => {
          try {
            const workspaceId = await resolveWorkspaceForCall({
              requested: input.workspace_id,
              extra,
              ctx: args.ctx,
              skipSessionCheck: args.skipSessionCheck,
            });
            const files = workspaceId
              ? await listMcpFilesForWorkspace(args.ctx.mcpServerId, workspaceId)
              : await listMcpFilesForServer(args.ctx.mcpServerId);
            // Readable text + lossless structuredContent (MCP's two channels).
            const lines = files.map(
              (f) =>
                `- ${f.name} (${f.mime_type}, ${f.size_bytes} bytes, ${f.status})\n  file_id: ${f.file_id}`,
            );
            return {
              content: [
                {
                  type: "text",
                  text:
                    files.length === 0
                      ? "No files uploaded in this workspace."
                      : `${files.length} file${files.length === 1 ? "" : "s"}:\n${lines.join("\n")}`,
                },
              ],
              structuredContent: { files, ...(workspaceId ? { workspace_id: workspaceId } : {}) },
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

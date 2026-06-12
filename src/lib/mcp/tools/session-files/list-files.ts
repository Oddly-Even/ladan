/**
 * `list_files` tool. Returns the calling session's
 * (mcpServerId, mcpSessionId) files. Sessionless calls error out — without
 * scoping, a list call would leak across all chat sessions sharing a bearer.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import { listMcpFilesForServer, listMcpFilesForSession } from "@/lib/files/uploaded-files";
import { assertSessionId, FileWorkbenchAuthError } from "./authorize";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const LIST_FILES_KIND = "list_files" as const;

const DEFAULT_DESCRIPTION =
  "List files uploaded in the current chat session. Returns each file_id with its name, MIME type, size, status, and expiry.";

// No input args.
const InputSchema = z.object({});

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
        async (_input, extra) => {
          try {
            const files = args.skipSessionCheck
              ? await listMcpFilesForServer(args.ctx.mcpServerId)
              : await listMcpFilesForSession(
                  args.ctx.mcpServerId,
                  assertSessionId(extra?.sessionId),
                );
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
                      ? "No files uploaded in this session."
                      : `${files.length} file${files.length === 1 ? "" : "s"}:\n${lines.join("\n")}`,
                },
              ],
              structuredContent: { files },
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

/**
 * `file_workbench_ingest_url` tool. The MCP-driven file ingestion path:
 * the host (eneo's chat backend) hands the LLM a signed URL pointing at
 * the file the user uploaded; the LLM calls this tool with that URL; our
 * server downloads, validates MIME + size, persists, queues ingest,
 * returns `file_id`. The file_id flows into qa/summarize/list_files/
 * delete_file under the same session.
 *
 * The bytes never travel over MCP JSON — only the URL does. SSRF guarding
 * is enforced upstream in `fetchFileFromUrl`.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import { performMcpUploadFromUrl, McpUploadError } from "@/lib/files/mcp-upload";
import { assertSessionId, FileWorkbenchAuthError } from "./authorize";

export const FILE_WORKBENCH_INGEST_URL_KIND = "file_workbench_ingest_url" as const;

const DEFAULT_DESCRIPTION =
  "Fetch a file from a (signed) HTTPS URL, index it, and return a file_id usable by qa/summarize/list_files/delete_file in the same session. Bytes never travel over MCP — only the URL does.";

export const IngestUrlInputSchema = z.object({
  url: z.url().describe("HTTPS URL pointing at the file to ingest. Signed URLs are encouraged."),
  filename: z
    .string()
    .min(1)
    .max(200)
    .optional()
    .describe(
      "Optional override for the stored filename. Falls back to Content-Disposition or the URL pathname.",
    ),
});

export type BuildFileWorkbenchIngestUrlArgs = {
  toolName: string;
  description?: string;
  ctx: ToolContext;
};

export function buildFileWorkbenchIngestUrlTool(
  args: BuildFileWorkbenchIngestUrlArgs,
): ToolDefinition {
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const inputSchema = IngestUrlInputSchema.shape;
  return {
    name: args.toolName,
    description,
    inputSchema,
    register(server: McpServer) {
      server.registerTool(args.toolName, { description, inputSchema }, async (input, extra) => {
        try {
          const sessionId = assertSessionId(extra?.sessionId);
          const result = await performMcpUploadFromUrl(
            args.ctx.mcpServerSlug,
            sessionId,
            input.url,
            { filename: input.filename },
          );
          return { content: [{ type: "text", text: JSON.stringify(result) }] };
        } catch (err) {
          if (err instanceof FileWorkbenchAuthError) {
            return {
              content: [{ type: "text", text: err.message }],
              isError: true,
            };
          }
          if (err instanceof McpUploadError) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({ error: err.message, status: err.status }),
                },
              ],
              isError: true,
            };
          }
          throw err;
        }
      });
    },
  };
}

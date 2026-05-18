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
import { eq } from "drizzle-orm";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { db } from "@/lib/db/client";
import { uploadedFile } from "@/lib/db/schema";
import { loadConfig } from "@/lib/config";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import { performMcpUploadFromUrl, McpUploadError } from "@/lib/files/mcp-upload";
import {
  FileIngestFailedError,
  FileIngestTimeoutError,
  waitForFileReady as defaultWaitForFileReady,
  type UploadedFileRow,
} from "@/lib/files/uploaded-files";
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

/**
 * Test-injection seam. Production omits this — the real `waitForFileReady`
 * polls `uploaded_file.status` until the BullMQ worker flips it to `ready`.
 * Tests inject a stub that drives `processFileIngest` synchronously, since
 * the worker isn't running in the test process.
 */
export type IngestUrlDeps = {
  waitForFileReady?: typeof defaultWaitForFileReady;
  /** Override the default 30s timeout. Used by the timeout-behavior test. */
  waitTimeoutMs?: number;
};

export type BuildFileWorkbenchIngestUrlArgs = {
  toolName: string;
  description?: string;
  ctx: ToolContext;
  deps?: IngestUrlDeps;
};

/**
 * Match URLs of the form `{publicBaseUrl}/api/mcp/files/{file_id}` minted
 * by our own (slug-less) REST upload. Look up the file by id and confirm
 * it belongs to the current MCP server (cross-server pivot guard). Return
 * the existing file's metadata; the tool surfaces it as if a fresh ingest
 * happened — but no fetch, no duplicate row.
 */
async function resolveSelfUrl(
  rawUrl: string,
  ctx: ToolContext,
): Promise<{
  file_id: string;
  url: string;
  status: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  expires_at: string | null;
} | null> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  const baseUrl = new URL(ctx.publicBaseUrl);
  if (url.host !== baseUrl.host) return null;
  // Slug-less, protocol-agnostic path shape: /api/files/{file_id}
  const match = url.pathname.match(/^\/api\/files\/([0-9a-f-]{36})\/?$/i);
  if (!match) return null;
  const fileId = match[1]!;

  const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, fileId)).limit(1);
  if (!row || row.mcpServerId !== ctx.mcpServerId) return null;

  const apiBase = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  return {
    file_id: row.id,
    url: `${apiBase}/api/files/${row.id}`,
    status: row.status,
    name: row.name,
    mime_type: row.mimeType,
    size_bytes: row.sizeBytes,
    expires_at: row.expiresAt ? row.expiresAt.toISOString() : null,
  };
}

export function buildFileWorkbenchIngestUrlTool(
  args: BuildFileWorkbenchIngestUrlArgs,
): ToolDefinition {
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const inputSchema = IngestUrlInputSchema.shape;
  const waitForFileReady = args.deps?.waitForFileReady ?? defaultWaitForFileReady;
  const waitTimeoutMs = args.deps?.waitTimeoutMs;
  return {
    name: args.toolName,
    description,
    inputSchema,
    register(server: McpServer) {
      server.registerTool(args.toolName, { description, inputSchema }, async (input, extra) => {
        try {
          const sessionId = assertSessionId(extra?.sessionId);
          // Resolve the file id via one of two paths:
          //   1. Self-URL short-circuit: the URL points at our own REST
          //      upload endpoint, so look up the existing file row.
          //   2. External URL: fetch + index via `performMcpUploadFromUrl`.
          let fileId: string;
          const selfHit = await resolveSelfUrl(input.url, args.ctx);
          if (selfHit) {
            fileId = selfHit.file_id;
          } else {
            const uploaded = await performMcpUploadFromUrl(
              args.ctx.mcpServerSlug,
              sessionId,
              input.url,
              { filename: input.filename },
            );
            fileId = uploaded.file_id;
          }

          // Block until the worker finishes ingestion. Both paths converge
          // here so a subsequent qa/summarize call from the same LLM turn
          // is guaranteed to see status='ready'. Without this wait, the
          // LLM's follow-up tool call races the worker and gets a confusing
          // "forbidden, expired, or not-yet-ready" error.
          const ready: UploadedFileRow = await waitForFileReady(fileId, {
            ...(waitTimeoutMs !== undefined ? { timeoutMs: waitTimeoutMs } : {}),
          });

          const apiBase = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
          const payload = {
            file_id: ready.id,
            url: `${apiBase}/api/files/${ready.id}`,
            status: ready.status,
            name: ready.name,
            mime_type: ready.mimeType,
            size_bytes: ready.sizeBytes,
            expires_at: ready.expiresAt ? ready.expiresAt.toISOString() : null,
          };
          return { content: [{ type: "text", text: JSON.stringify(payload) }] };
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
          if (err instanceof FileIngestTimeoutError) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    error: `file is still ${err.lastStatus} after ${err.waitedMs}ms — retry ingest_url with the same URL to keep waiting, or poll list_files until status='ready'.`,
                    file_id: err.fileId,
                    status: err.lastStatus,
                  }),
                },
              ],
              isError: true,
            };
          }
          if (err instanceof FileIngestFailedError) {
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    error: err.message,
                    file_id: err.fileId,
                    status: "failed",
                  }),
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

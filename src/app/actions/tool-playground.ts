"use server";

/**
 * Operator-facing tool playground actions. Session-gated (no bearer); the
 * playground exists so operators can verify retrieval end-to-end from the
 * UI without spinning up MCP Inspector or wiring a real chat client.
 *
 * Dispatch runs through `runToolViaMcp` — an in-memory MCP transport pair
 * that exercises the real tool builders + ctx wiring, so every tool kind
 * works identically here and over the wire.
 *
 * File handling mirrors the production wire shape exactly: `uploadToStaging`
 * only stages bytes (the `/api/uploads` tier) and hands back a temp URL; the
 * operator then runs the server's ingest tool on that URL, just like an LLM
 * would. Staging never triggers ingestion.
 */
import { requireCan } from "@/lib/auth/authz";
import { runToolViaMcp, type PlaygroundResult } from "@/lib/mcp/tools/run-tool-via-mcp";
import {
  performStagedUpload,
  StagedUploadError,
  type StagedUploadPublic,
} from "@/lib/files/staged-files";
import {
  listMcpFilesForSession,
  deleteMcpFileScopedToSession,
  type McpFilePublic,
} from "@/lib/files/uploaded-files";
import { loadMcpServerBySlug } from "@/lib/mcp/mcp-servers";

export async function runToolOnServerAction(input: {
  serverSlug: string;
  toolName: string;
  args: Record<string, unknown>;
  /** Optional override; defaults to a random per-call UUID on the server. */
  sessionId?: string;
  /**
   * When set, run under this Access grant's effective scope (collection +
   * capability ceiling applied). Used by the grant's effective-tools tester on
   * the Access detail page; the gate becomes `manage ApiKey`.
   */
  apiKeyId?: string;
}): Promise<PlaygroundResult> {
  const user = await requireCan("manage", input.apiKeyId ? "ApiKey" : "McpServer");
  // Thread the operator onto ctx.actor (same wiring as the playground chat
  // route) so privileged tools — management ops — are testable here too.
  return runToolViaMcp({ ...input, operator: { userId: user.id, role: user.role } });
}

/**
 * Stage a file via the shared `performStagedUpload` helper (same path the
 * `POST /api/uploads` route uses). Returns a temp URL + metadata; the file is
 * NOT ingested. To bring it into a session the operator runs the server's
 * ingest tool on `staged.url`, exactly like a chat host + LLM would.
 *
 * Form fields: `file` (the bytes).
 */
export async function uploadToStagingAction(
  formData: FormData,
  apiKeyId?: string,
): Promise<StagedUploadPublic> {
  await requireCan("manage", apiKeyId ? "ApiKey" : "McpServer");
  const file = formData.get("file");
  if (!(file instanceof File)) throw new Error("file required");
  if (file.size === 0) throw new Error("file is empty");
  try {
    return await performStagedUpload(file);
  } catch (err) {
    if (err instanceof StagedUploadError) {
      throw new Error(`${err.message} (HTTP ${err.status})`);
    }
    throw err;
  }
}

/**
 * List visible files for the current playground session. With the staging
 * tier in place, every file in `uploaded_file` is session-scoped (host-scoped
 * is retired), but `listMcpFilesForSession` still handles the case
 * defensively.
 */
export async function listFilesInPlaygroundAction(
  serverSlug: string,
  sessionId: string,
  apiKeyId?: string,
): Promise<McpFilePublic[]> {
  await requireCan("manage", apiKeyId ? "ApiKey" : "McpServer");
  const server = await loadMcpServerBySlug(serverSlug);
  if (!server) throw new Error(`MCP server "${serverSlug}" not found`);
  return listMcpFilesForSession(server.id, sessionId);
}

export async function deleteFileInPlaygroundAction(
  serverSlug: string,
  sessionId: string,
  fileId: string,
  apiKeyId?: string,
): Promise<{ deleted: boolean }> {
  await requireCan("manage", apiKeyId ? "ApiKey" : "McpServer");
  const server = await loadMcpServerBySlug(serverSlug);
  if (!server) throw new Error(`MCP server "${serverSlug}" not found`);
  return deleteMcpFileScopedToSession(fileId, server.id, sessionId);
}

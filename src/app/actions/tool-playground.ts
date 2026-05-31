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
 * Upload affordance now mirrors the production wire shape: bytes go through
 * the staging tier (`performStagedUpload`), the panel/dialog then drives
 * `ingest_urls` on the returned URL just like an LLM would.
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
}): Promise<PlaygroundResult> {
  await requireCan("manage", "McpServer");
  return runToolViaMcp(input);
}

/**
 * Stage a file via the shared `performStagedUpload` helper (same path the
 * `POST /api/uploads` route uses). Returns the staged metadata; callers are
 * expected to follow up with `runToolOnServerAction("ingest_urls", ...)` to
 * actually bring the file into an MCP session.
 *
 * Form fields: `file` (the bytes).
 */
export async function uploadToStagingAction(formData: FormData): Promise<StagedUploadPublic> {
  await requireCan("manage", "McpServer");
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
 * Convenience for the "Files in this session" panel: stage the file AND
 * run `ingest_urls` against the resulting URL in one server round-trip.
 * Mirrors what a chat host + LLM combination does in prod, just
 * pre-empted server-side so the operator gets a one-click upload UX.
 */
export async function uploadAndIngestForPlaygroundAction(
  formData: FormData,
  serverSlug: string,
  sessionId: string,
): Promise<{ staged: StagedUploadPublic; ingest: PlaygroundResult }> {
  await requireCan("manage", "McpServer");
  const staged = await uploadToStagingAction(formData);
  const ingest = await runToolViaMcp({
    serverSlug,
    toolName: "ingest_urls",
    args: { urls: [staged.url] },
    sessionId,
  });
  return { staged, ingest };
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
): Promise<McpFilePublic[]> {
  await requireCan("manage", "McpServer");
  const server = await loadMcpServerBySlug(serverSlug);
  if (!server) throw new Error(`MCP server "${serverSlug}" not found`);
  return listMcpFilesForSession(server.id, sessionId);
}

export async function deleteFileInPlaygroundAction(
  serverSlug: string,
  sessionId: string,
  fileId: string,
): Promise<{ deleted: boolean }> {
  await requireCan("manage", "McpServer");
  const server = await loadMcpServerBySlug(serverSlug);
  if (!server) throw new Error(`MCP server "${serverSlug}" not found`);
  return deleteMcpFileScopedToSession(fileId, server.id, sessionId);
}

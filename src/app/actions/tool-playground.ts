"use server";

/**
 * Operator-facing tool playground actions. Session-gated (no bearer); the
 * playground exists so operators can verify retrieval end-to-end from the
 * UI without spinning up MCP Inspector or wiring a real chat client.
 *
 * Dispatch runs through `runToolViaMcp` — an in-memory MCP transport pair
 * that exercises the real tool builders + ctx wiring, so every tool kind
 * works identically here and over the wire.
 */
import { requireSession } from "@/lib/auth/session";
import { runToolViaMcp, type PlaygroundResult } from "@/lib/mcp/tools/run-tool-via-mcp";
import { performMcpUpload, type McpUploadResult, McpUploadError } from "@/lib/files/mcp-upload";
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
  await requireSession();
  return runToolViaMcp(input);
}

/**
 * Direct service-to-service upload to the eneo-knowledge file backend.
 * Used by the "Files in this session" playground panel to test the
 * storage-less-host integration path. The form fields:
 *   - `file`: the bytes
 *   - `serverSlug`: MCP server slug
 *   - `sessionId` (optional): when present and non-empty → session-scoped;
 *     when absent or empty → host-scoped (permanent).
 */
export async function uploadFileToServerAction(formData: FormData): Promise<McpUploadResult> {
  await requireSession();
  const slug = formData.get("serverSlug");
  if (typeof slug !== "string" || !slug) throw new Error("serverSlug required");
  const file = formData.get("file");
  if (!(file instanceof File)) throw new Error("file required");
  if (file.size === 0) throw new Error("file is empty");
  const sessionRaw = formData.get("sessionId");
  const sessionId =
    typeof sessionRaw === "string" && sessionRaw.trim().length > 0 ? sessionRaw.trim() : undefined;
  try {
    return await performMcpUpload(slug, sessionId, file);
  } catch (err) {
    if (err instanceof McpUploadError) {
      throw new Error(`${err.message} (HTTP ${err.status})`);
    }
    throw err;
  }
}

/**
 * List visible files for the current playground session: session-scoped rows
 * for `sessionId` AND host-scoped rows under the server. Mirrors what the
 * MCP `list_files` tool returns.
 */
export async function listFilesInPlaygroundAction(
  serverSlug: string,
  sessionId: string,
): Promise<McpFilePublic[]> {
  await requireSession();
  const server = await loadMcpServerBySlug(serverSlug);
  if (!server) throw new Error(`MCP server "${serverSlug}" not found`);
  return listMcpFilesForSession(server.id, sessionId);
}

/**
 * Delete a visible file from the current playground session. Host-scoped
 * files are deletable from any session — the operator is taking the action
 * deliberately from the panel.
 */
export async function deleteFileInPlaygroundAction(
  serverSlug: string,
  sessionId: string,
  fileId: string,
): Promise<{ deleted: boolean }> {
  await requireSession();
  const server = await loadMcpServerBySlug(serverSlug);
  if (!server) throw new Error(`MCP server "${serverSlug}" not found`);
  return deleteMcpFileScopedToSession(fileId, server.id, sessionId);
}

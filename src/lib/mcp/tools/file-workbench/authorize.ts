/**
 * Authorization helpers for file-workbench tools. Two invariants:
 *
 *   1. The MCP session must be established (file-workbench tools refuse to
 *      run without it — the bearer is shared by many chat sessions, so it
 *      can't be the only scoping key). The session id comes from the MCP
 *      transport's `RequestHandlerExtra.sessionId`, which the SDK sets
 *      after the `initialize` handshake. Stateless clients (no
 *      `sessionIdGenerator` on the server side) won't have one and will
 *      get a clear error.
 *   2. Any file_id the LLM passes in must belong to the same
 *      `(mcp_server_id, mcp_session_id)` pair AND be `ready` AND not yet
 *      expired. This is the single chokepoint that enforces cross-session
 *      isolation.
 */
import { and, eq, gt, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { uploadedFile } from "@/lib/db/schema";

export class FileWorkbenchAuthError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FileWorkbenchAuthError";
  }
}

export function assertSessionId(sessionId: string | undefined): string {
  if (!sessionId) {
    throw new FileWorkbenchAuthError(
      "MCP session required for file-workbench tools — your client must run `initialize` and echo the returned Mcp-Session-Id on every subsequent request.",
    );
  }
  return sessionId;
}

export async function assertSessionOwnsFiles(
  fileIds: string[],
  mcpServerId: string,
  sessionId: string,
): Promise<void> {
  if (fileIds.length === 0) return;
  const rows = await db
    .select({ id: uploadedFile.id })
    .from(uploadedFile)
    .where(
      and(
        inArray(uploadedFile.id, fileIds),
        eq(uploadedFile.mcpServerId, mcpServerId),
        eq(uploadedFile.mcpSessionId, sessionId),
        eq(uploadedFile.status, "ready"),
        gt(uploadedFile.expiresAt, new Date()),
      ),
    );
  const found = new Set(rows.map((r) => r.id));
  const missing = fileIds.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw new FileWorkbenchAuthError(
      `forbidden, expired, or not-yet-ready file(s): ${missing.join(", ")}`,
    );
  }
}

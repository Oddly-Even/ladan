/**
 * Authorization helpers for file-workbench tools. Two invariants:
 *
 *   1. The MCP session must be established (file-workbench tools refuse to
 *      run without it — the bearer is shared by many chat sessions, so it
 *      can't be the only scoping key). The session id comes from the MCP
 *      transport's `RequestHandlerExtra.sessionId`, which the SDK sets
 *      after the `initialize` handshake.
 *   2. Any file_id the LLM passes in must be visible to the current
 *      `(mcp_server_id, mcp_session_id)` pair — either session-scoped to
 *      THIS session (mcp_session_id matches AND not expired) or host-scoped
 *      under the same server (mcp_session_id IS NULL). It must also be
 *      `status='ready'`. Cross-server attempts get rejected; cross-session
 *      attempts on session-scoped files get rejected; host-scoped files
 *      are visible from any session.
 */
import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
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
  const now = new Date();
  const rows = await db
    .select({ id: uploadedFile.id })
    .from(uploadedFile)
    .where(
      and(
        inArray(uploadedFile.id, fileIds),
        eq(uploadedFile.mcpServerId, mcpServerId),
        eq(uploadedFile.status, "ready"),
        or(
          // session-scoped: must match the calling session AND not be expired
          and(eq(uploadedFile.mcpSessionId, sessionId), gt(uploadedFile.expiresAt, now)),
          // host-scoped: visible from any session under the same server, no expiry
          isNull(uploadedFile.mcpSessionId),
        ),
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

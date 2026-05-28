/**
 * Authorization helpers for file-workbench tools. Three invariants:
 *
 *   1. The MCP session must be established (file-workbench tools refuse to
 *      run without it — the bearer is shared by many chat sessions, so it
 *      can't be the only scoping key). The session id comes from the MCP
 *      transport's `RequestHandlerExtra.sessionId`, which the SDK sets
 *      after the `initialize` handshake.
 *   2. Any file the LLM passes in must be visible to the current
 *      `(mcp_server_id, mcp_session_id)` pair — either session-scoped to
 *      THIS session (mcp_session_id matches AND not expired) or host-scoped
 *      under the same server (mcp_session_id IS NULL). It must also be
 *      `status='ready'`. Cross-server attempts get rejected; cross-session
 *      attempts on session-scoped files get rejected; host-scoped files
 *      are visible from any session.
 *   3. The name portion of the composite `file_id` must match
 *      `uploaded_file.name` after NFC normalization. A name mismatch is a
 *      strong signal of LLM hallucination or tampering — we surface it as
 *      a distinct error and log at WARN so operators can trace it.
 */
import { and, eq, gt, inArray, isNull, or } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { uploadedFile } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import { normalizeName, type FileRef } from "./file-ref";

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

/**
 * Validate that every supplied `FileRef` resolves to a file the calling
 * session can act on AND that the embedded name matches what's stored.
 *
 * Two failure modes, surfaced separately:
 *   - **Forbidden / expired / not-yet-ready**: the UUID didn't match any
 *     row the session can see. Same opaque surface as before — doesn't
 *     leak whether the id exists under a different scope.
 *   - **Name mismatch**: the UUID resolved but the embedded filename
 *     disagrees with `uploaded_file.name`. Explicit error to nudge the
 *     LLM to copy the composite verbatim from ingest_urls / list_files.
 *     Logged at WARN.
 */
export async function assertSessionOwnsFiles(
  refs: FileRef[],
  mcpServerId: string,
  sessionId: string | undefined,
): Promise<void> {
  if (refs.length === 0) return;
  const uuids = refs.map((r) => r.uuid);
  const now = new Date();
  // When sessionId is undefined (skip_session_check mode), only host-scoped
  // files (mcp_session_id IS NULL) are visible — session-scoped rows are
  // never matched in that mode.
  const scopeFilter = sessionId
    ? or(
        and(eq(uploadedFile.mcpSessionId, sessionId), gt(uploadedFile.expiresAt, now)),
        isNull(uploadedFile.mcpSessionId),
      )
    : isNull(uploadedFile.mcpSessionId);
  const rows = await db
    .select({ id: uploadedFile.id, name: uploadedFile.name })
    .from(uploadedFile)
    .where(
      and(
        inArray(uploadedFile.id, uuids),
        eq(uploadedFile.mcpServerId, mcpServerId),
        eq(uploadedFile.status, "ready"),
        scopeFilter,
      ),
    );
  const found = new Map(rows.map((r) => [r.id, r.name]));
  const missing = refs.filter((r) => !found.has(r.uuid));
  if (missing.length > 0) {
    throw new FileWorkbenchAuthError(
      `forbidden, expired, or not-yet-ready file(s): ${missing.map((r) => r.uuid).join(", ")}`,
    );
  }
  const mismatched = refs
    .map((r) => ({ ref: r, stored: found.get(r.uuid)! }))
    .filter(({ ref, stored }) => normalizeName(ref.name) !== normalizeName(stored));
  if (mismatched.length > 0) {
    for (const m of mismatched) {
      logger.warn(
        {
          uuid: m.ref.uuid,
          got: m.ref.name,
          expected: m.stored,
          mcpServerId,
          sessionId,
        },
        "file-workbench: file_id name mismatch (possible LLM hallucination or tampering)",
      );
    }
    const first = mismatched[0]!;
    throw new FileWorkbenchAuthError(
      `file_id name mismatch — '${first.ref.name}' for uuid ${first.ref.uuid} (expected '${first.stored}'); use the file_id verbatim from ingest_urls / list_files`,
    );
  }
}

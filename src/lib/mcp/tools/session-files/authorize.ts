/**
 * Authorization helpers for session-file tools (shared by the file-workbench,
 * audio, and tabular tool sets). Three invariants:
 *
 *   1. The MCP session must be established (session-file tools refuse to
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

// Name is historical — thrown by every session-file consumer (workbench, audio, tabular).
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
 *     row the session can see. Stays scope-opaque about the specific id
 *     (says nothing about whether it exists under a different scope), but
 *     names THIS server and reminds the model that a file_id is bound to
 *     the server it was ingested on — the common failure is calling qa on
 *     a different server than the one the file was ingested on.
 *   - **Name mismatch**: the UUID resolved but the embedded filename
 *     disagrees with `uploaded_file.name`. Explicit error to nudge the
 *     LLM to copy the composite verbatim from ingest_urls / list_files.
 *     Logged at WARN.
 */
export async function assertSessionOwnsFiles(
  refs: FileRef[],
  mcpServerId: string,
  sessionId: string | undefined,
  serverSlug?: string,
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
  // Select `status` rather than filtering on `status='ready'`, so a file that
  // exists-but-isn't-ready can be told apart from one that's truly forbidden/
  // missing. Non-ready files are still refused — just with an actionable
  // reason ("still processing — poll list_files") instead of a vague auth
  // error. The scope filter is unchanged, so isolation is preserved.
  const rows = await db
    .select({ id: uploadedFile.id, name: uploadedFile.name, status: uploadedFile.status })
    .from(uploadedFile)
    .where(
      and(inArray(uploadedFile.id, uuids), eq(uploadedFile.mcpServerId, mcpServerId), scopeFilter),
    );
  const byId = new Map(rows.map((r) => [r.id, r]));
  const notFound = refs.filter((r) => !byId.has(r.uuid));
  if (notFound.length > 0) {
    const here = serverSlug ? ` on this server (“${serverSlug}”)` : "";
    throw new FileWorkbenchAuthError(
      `forbidden, expired, or unknown file(s)${here}: ${notFound.map((r) => r.uuid).join(", ")}. ` +
        `A file_id only works on the server it was ingested on — re-ingest it here with ingest_urls, ` +
        `or run qa/summarize on the server where you ingested it.`,
    );
  }
  const failed = refs.filter((r) => byId.get(r.uuid)!.status === "failed");
  if (failed.length > 0) {
    throw new FileWorkbenchAuthError(
      `file ingest failed for: ${failed
        .map((r) => byId.get(r.uuid)!.name)
        .join(", ")} — re-upload or check the source.`,
    );
  }
  const notReady = refs.filter((r) => byId.get(r.uuid)!.status !== "ready");
  if (notReady.length > 0) {
    throw new FileWorkbenchAuthError(
      `file(s) still processing: ${notReady
        .map((r) => byId.get(r.uuid)!.name)
        .join(", ")} — poll list_files until status is "ready", then retry.`,
    );
  }
  const found = new Map(rows.map((r) => [r.id, r.name]));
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

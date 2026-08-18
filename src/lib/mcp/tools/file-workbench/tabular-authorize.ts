/**
 * Tabular-tool authorization. Sibling of `authorize.ts` (which gates
 * qa/summarize on `status='ready'` text files) — this module gates the
 * tabular tools (`inspect_table`, `query_table`) on `tabular_metadata IS NOT
 * NULL` and surfaces the file's `tabularMetadata` + `storageKey` so the tool
 * can run DuckDB without an extra round trip. Also exports a helper qa/
 * summarize call to reject tabular file_ids with a pointer to the right tool.
 */
import { and, eq, gt, inArray, isNotNull, isNull, or } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { uploadedFile } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import type { TabularMetadata } from "@/lib/files/tabular/types";
import { FileWorkbenchAuthError } from "../session-files/authorize";
import { normalizeName, type FileRef } from "../session-files/file-ref";

export type AuthorizedTabularFile = {
  id: string;
  name: string;
  contentHash: Buffer;
  storageKey: string;
  tabularMetadata: TabularMetadata;
};

/**
 * Resolve a single `FileRef` to a tabular `uploaded_file` row visible to the
 * calling (server, workspace). One query combines four checks:
 *   1. UUID exists and is visible (workspace-scoped to THIS workspace or
 *      host-scoped under this server, not expired)
 *   2. `status = 'ready'`
 *   3. `tabular_metadata IS NOT NULL` (file went through the tabular ingest)
 *   4. Composite name matches the stored `uploaded_file.name`
 *
 * On miss we issue a second narrowed query to tell "not tabular" apart from
 * "forbidden/expired" — both are valid LLM-side errors but the messages
 * differ. Cost: one round trip on the happy path, two on the rare miss.
 */
export async function loadAuthorizedTabularFile(
  ref: FileRef,
  mcpServerId: string,
  workspaceId: string | undefined,
): Promise<AuthorizedTabularFile> {
  const now = new Date();
  // When workspaceId is undefined (skip_session_check mode, or no workspace
  // resolved), only host-scoped files are visible.
  const scopeFilter = workspaceId
    ? or(
        and(eq(uploadedFile.workspaceId, workspaceId), gt(uploadedFile.expiresAt, now)),
        isNull(uploadedFile.workspaceId),
      )
    : isNull(uploadedFile.workspaceId);
  const [row] = await db
    .select({
      id: uploadedFile.id,
      name: uploadedFile.name,
      contentHash: uploadedFile.contentHash,
      storageKey: uploadedFile.storageKey,
      tabularMetadata: uploadedFile.tabularMetadata,
    })
    .from(uploadedFile)
    .where(
      and(
        eq(uploadedFile.id, ref.uuid),
        eq(uploadedFile.mcpServerId, mcpServerId),
        eq(uploadedFile.status, "ready"),
        isNotNull(uploadedFile.tabularMetadata),
        scopeFilter,
      ),
    )
    .limit(1);
  if (!row) {
    const [maybeNonTabular] = await db
      .select({ id: uploadedFile.id })
      .from(uploadedFile)
      .where(
        and(
          eq(uploadedFile.id, ref.uuid),
          eq(uploadedFile.mcpServerId, mcpServerId),
          eq(uploadedFile.status, "ready"),
          isNull(uploadedFile.tabularMetadata),
          scopeFilter,
        ),
      )
      .limit(1);
    if (maybeNonTabular) {
      throw new FileWorkbenchAuthError(
        `file ${ref.uuid} is not tabular — use qa or summarize for prose/document files; inspect_table and query_table only operate on csv/xlsx`,
      );
    }
    // Diagnostic: when the row genuinely doesn't match the caller's scope,
    // probe the unscoped row so the server log says WHY (workspace drift
    // vs. expiry vs. wrong server vs. truly missing uuid). Probe-resistance
    // stays intact on the LLM-facing surface — the thrown message stays
    // opaque; only the operator's log carries the disambiguation.
    const [diag] = await db
      .select({
        mcpServerId: uploadedFile.mcpServerId,
        workspaceId: uploadedFile.workspaceId,
        status: uploadedFile.status,
        expiresAt: uploadedFile.expiresAt,
        tabularMetadata: uploadedFile.tabularMetadata,
      })
      .from(uploadedFile)
      .where(eq(uploadedFile.id, ref.uuid))
      .limit(1);
    logger.warn(
      {
        uuid: ref.uuid,
        callerServerId: mcpServerId,
        callerWorkspaceId: workspaceId,
        rowExists: !!diag,
        rowServerId: diag?.mcpServerId ?? null,
        rowWorkspaceId: diag?.workspaceId ?? null,
        rowStatus: diag?.status ?? null,
        rowExpiresAt: diag?.expiresAt?.toISOString() ?? null,
        rowTabular: diag ? diag.tabularMetadata !== null : null,
        now: now.toISOString(),
      },
      "tabular tool: file lookup miss — see fields to disambiguate workspace drift / expiry / wrong server",
    );
    // Tell "exists but not ready yet" apart from forbidden/missing so a
    // freshly-uploaded table gives an actionable poll instruction. Only reveal
    // status for an in-scope row (same server + this workspace or host-scoped);
    // out-of-scope rows stay opaque (probe-resistance).
    if (diag && diag.mcpServerId === mcpServerId && diag.status !== "ready") {
      const inScope = diag.workspaceId === null || diag.workspaceId === workspaceId;
      if (inScope) {
        if (diag.status === "failed") {
          throw new FileWorkbenchAuthError(
            `file ingest failed for ${ref.uuid} — re-upload or check the source.`,
          );
        }
        throw new FileWorkbenchAuthError(
          `file ${ref.uuid} is still ${diag.status} — poll list_files until status is "ready", then retry.`,
        );
      }
    }
    throw new FileWorkbenchAuthError(`forbidden, expired, or unknown file: ${ref.uuid}`);
  }
  if (normalizeName(ref.name) !== normalizeName(row.name)) {
    logger.warn(
      { uuid: ref.uuid, got: ref.name, expected: row.name, mcpServerId, workspaceId },
      "tabular tool: file_id name mismatch (possible LLM hallucination or tampering)",
    );
    throw new FileWorkbenchAuthError(
      `file_id name mismatch — '${ref.name}' for uuid ${ref.uuid} (expected '${row.name}'); use the file_id verbatim from ingest_urls / list_files`,
    );
  }
  if (!row.tabularMetadata || !row.contentHash) {
    // Both are invariants of the WHERE — narrow for TS without trusting the
    // type system to know that.
    throw new FileWorkbenchAuthError(`internal: tabular file ${ref.uuid} missing metadata`);
  }
  return {
    id: row.id,
    name: row.name,
    contentHash: row.contentHash,
    storageKey: row.storageKey,
    tabularMetadata: row.tabularMetadata,
  };
}

/**
 * Reject any tabular file_id in a multi-file qa/summarize call so the LLM
 * gets a pointer to the right tool instead of an empty retrieval. Called
 * AFTER `assertWorkspaceOwnsFiles` succeeds — at that point the uuids are
 * known to exist and be visible; we still re-filter on scope as defense in
 * depth.
 */
export async function assertNoTabularFiles(
  refs: FileRef[],
  mcpServerId: string,
  workspaceId: string | undefined,
): Promise<void> {
  if (refs.length === 0) return;
  const now = new Date();
  const scopeFilter = workspaceId
    ? or(
        and(eq(uploadedFile.workspaceId, workspaceId), gt(uploadedFile.expiresAt, now)),
        isNull(uploadedFile.workspaceId),
      )
    : isNull(uploadedFile.workspaceId);
  const rows = await db
    .select({ id: uploadedFile.id, name: uploadedFile.name })
    .from(uploadedFile)
    .where(
      and(
        inArray(
          uploadedFile.id,
          refs.map((r) => r.uuid),
        ),
        eq(uploadedFile.mcpServerId, mcpServerId),
        isNotNull(uploadedFile.tabularMetadata),
        scopeFilter,
      ),
    );
  if (rows.length > 0) {
    const names = rows.map((r) => `'${r.name}'`).join(", ");
    throw new FileWorkbenchAuthError(
      `tabular file(s) ${names} — use query_table or inspect_table; qa and summarize operate on prose/document files only`,
    );
  }
}

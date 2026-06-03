/**
 * Cross-cutting tool-kind capability policy — one place that classifies tool
 * KINDS by what they imply about the server exposing them. The upload gate
 * (`src/lib/files/mcp-upload.ts`), the playground session bar, and the operator
 * "accepts file uploads" badge all derive from this, instead of hard-coding a
 * set of template ids that can drift from the actual tool surface.
 *
 * Pure constants only — safe to import from both client components and the
 * `lib/files` upload path.
 */

/**
 * Kinds that INTAKE file bytes. Their presence on a server is the definition of
 * "this server accepts file uploads" — it drives the `POST /api/mcp/{slug}/files`
 * gate and the operator badge. qa / summarize / list_files / delete_file /
 * inspect_table / query_table / transcribe only *consume* already-ingested
 * files, so they are deliberately NOT intake kinds.
 */
export const FILE_INTAKE_TOOL_KINDS: ReadonlySet<string> = new Set(["file_workbench_ingest_url"]);

export function isFileIntakeToolKind(kind: string): boolean {
  return FILE_INTAKE_TOOL_KINDS.has(kind);
}

/** True if any of the given tool kinds intakes files (server accepts uploads). */
export function serverToolKindsAcceptFiles(kinds: Iterable<string>): boolean {
  for (const k of kinds) if (FILE_INTAKE_TOOL_KINDS.has(k)) return true;
  return false;
}

/**
 * Tool kinds whose handlers consume `ctx.sessionId`. The playground surfaces a
 * shared Mcp-Session-Id bar when any tool on the server is in this set, so all
 * dialogs run under the same session by default.
 */
export const SESSION_SCOPED_TOOL_KINDS: ReadonlySet<string> = new Set([
  "file_workbench_ingest_url",
  "file_workbench_list_files",
  "file_workbench_delete_file",
  "file_workbench_qa",
  "file_workbench_summarize",
  "file_workbench_transcribe",
  "file_workbench_audio_metadata",
  "file_workbench_inspect_table",
  "file_workbench_query_table",
]);

export function isSessionScopedToolKind(kind: string): boolean {
  return SESSION_SCOPED_TOOL_KINDS.has(kind);
}

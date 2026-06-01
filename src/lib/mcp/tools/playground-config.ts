/**
 * Pure constants the operator playground reads. Kept in `lib/` so both
 * client components (the dialog, the session bar) and server components
 * (the server-detail page) can import without crossing the boundary.
 */

/**
 * Tool kinds whose handlers consume `ctx.sessionId`. The playground
 * surfaces a shared Mcp-Session-Id bar when any tool on the server is in
 * this set, so all dialogs run under the same session by default.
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

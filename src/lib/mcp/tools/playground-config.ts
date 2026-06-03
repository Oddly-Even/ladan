/**
 * Client-safe import surface for the operator playground. Kept in `lib/` so
 * both client components (the dialog, the session bar) and server components
 * (the server-detail page) can import without crossing the boundary.
 *
 * The session-scoped classification itself lives in `capabilities.ts` (the
 * single cross-cutting tool-kind policy); re-exported here so existing
 * playground imports stay stable.
 */
export { SESSION_SCOPED_TOOL_KINDS, isSessionScopedToolKind } from "@/lib/mcp/tools/capabilities";

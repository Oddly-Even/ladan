/**
 * The `templateId`s of the code-seeded system endpoints (the admin control
 * plane + chat grounding). Deployment-wide infrastructure, not data endpoints:
 * UI surfaces filter them out of a grant's reachable-endpoint lists. The
 * control plane itself is guarded by the explicit-only `management`
 * capability (`src/lib/mcp/tools/capabilities.ts`), not by endpoint access.
 *
 * Leaf module by design — imported from both the MCP layer and
 * `src/lib/auth/api-keys.ts`, so it must stay dependency-free to avoid module
 * cycles. Must list the `templateId` of every entry in
 * `SYSTEM_TEMPLATE_SERVERS` (src/lib/mcp/provisioning.ts).
 */
export const SYSTEM_TEMPLATE_IDS: ReadonlySet<string> = new Set(["management", "grounding"]);

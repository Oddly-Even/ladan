/**
 * The `templateId`s of the code-seeded system endpoints (the admin control
 * plane + chat grounding). Deployment-wide infrastructure, not data endpoints:
 * UI surfaces filter them out of a grant's reachable-endpoint lists, and the
 * auth layer refuses `scopeKind='all'` implicit access to them — reaching a
 * system endpoint always requires an explicit `api_key_mcp_server` row.
 *
 * Leaf module by design — imported from both the MCP layer and
 * `src/lib/auth/api-keys.ts`, so it must stay dependency-free to avoid module
 * cycles. Must list the `templateId` of every entry in
 * `SYSTEM_TEMPLATE_SERVERS` (src/lib/mcp/provisioning.ts).
 */
export const SYSTEM_TEMPLATE_IDS: ReadonlySet<string> = new Set(["management", "grounding"]);

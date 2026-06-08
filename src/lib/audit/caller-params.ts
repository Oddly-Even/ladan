/**
 * The end-user (subject) fields recorded in `audit_log.params` for an MCP
 * call. Shared by BOTH audit sites — the native-wire route
 * (`src/app/mcp/[slug]/route.ts`) and the OpenAPI projection
 * (`src/app/mcp/[slug]/tools/[toolName]/route.ts`) — so the per-user trail is
 * identical whether the identity was asserted via forwarded headers or verified
 * via JWT. Empty object when there is no end-user (machine api_key / none).
 */
import type { CallerIdentity } from "@/lib/auth/oauth/types";

export function callerAuditParams(identity: CallerIdentity | null): Record<string, unknown> {
  if (!identity) return {};
  return {
    callerSub: identity.sub,
    callerEmail: identity.email,
    callerName: identity.name,
    callerPreferredUsername: identity.preferredUsername,
    callerRoles: identity.roles,
    callerGroups: identity.groups,
    callerTenant: identity.tenant,
    callerAssurance: identity.assurance,
    callerSource: identity.source,
    idpIssuer: identity.issuer,
    scopes: identity.scopes,
  };
}

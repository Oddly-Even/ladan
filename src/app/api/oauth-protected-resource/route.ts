/**
 * RFC 9728 Protected Resource Metadata (PRM) — consolidated doc covering
 * every oauth-mode MCP server in this deployment. Per-resource docs live
 * at `/.well-known/oauth-protected-resource/mcp/[slug]/route.ts`; this
 * endpoint exists so clients that prefer a single discovery hit (rather
 * than per-resource walks) can still enumerate.
 *
 * `resource` here is the deployment base URL. Per-resource consumers
 * should use the per-slug endpoint; this is best-thought-of as the
 * "deployment-wide" PRM doc plus the union of accepted scopes across
 * all oauth servers.
 *
 * Returns 404 if OAuth is not configured (OAUTH_ISSUER unset) — no point
 * publishing a PRM doc that points at no IdP.
 */
import { asIssuer } from "@/lib/auth/as/issuer";
import { loadConfig } from "@/lib/config";
import { listOAuthMcpServers } from "@/lib/mcp/mcp-servers";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const config = loadConfig();
  if (!config.OAUTH_ISSUER && !config.IDJAG_TRUSTED_ISSUER) {
    return new Response("OAuth not configured on this deployment", { status: 404 });
  }

  const servers = await listOAuthMcpServers();
  const allScopes = new Set<string>();
  for (const s of servers) for (const scope of s.effectiveScopes) allScopes.add(scope);

  // Union of issuers actually in use: the external IdP for `oauth` rows, the
  // embedded AS for `enterprise_oauth` rows.
  const issuers = new Set<string>();
  for (const s of servers) {
    if (s.authMode === "oauth" && config.OAUTH_ISSUER) issuers.add(config.OAUTH_ISSUER);
    if (s.authMode === "enterprise_oauth") issuers.add(asIssuer());
  }
  if (issuers.size === 0 && config.OAUTH_ISSUER) issuers.add(config.OAUTH_ISSUER);

  const body = {
    resource: config.PUBLIC_BASE_URL.replace(/\/+$/, ""),
    authorization_servers: [...issuers],
    bearer_methods_supported: ["header"],
    scopes_supported: [...allScopes].sort(),
    // Per-resource discovery — clients walk these for the precise scope
    // requirements of each MCP server.
    resource_documentation: servers.map((s) => ({
      slug: s.slug,
      resource: s.audience,
      scopes_supported: s.effectiveScopes,
    })),
  };

  return Response.json(body, {
    headers: { "cache-control": "no-store" },
  });
}

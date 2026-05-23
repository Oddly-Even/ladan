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
import { loadConfig } from "@/lib/config";
import { listOAuthMcpServers } from "@/lib/mcp/mcp-servers";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const config = loadConfig();
  if (!config.OAUTH_ISSUER) {
    return new Response("OAuth not configured on this deployment", { status: 404 });
  }

  const servers = await listOAuthMcpServers();
  const allScopes = new Set<string>();
  for (const s of servers) for (const scope of s.effectiveScopes) allScopes.add(scope);

  const body = {
    resource: config.PUBLIC_BASE_URL.replace(/\/+$/, ""),
    authorization_servers: [config.OAUTH_ISSUER],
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

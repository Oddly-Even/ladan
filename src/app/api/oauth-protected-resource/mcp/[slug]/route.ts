/**
 * Per-resource RFC 9728 Protected Resource Metadata for a specific MCP
 * server. The `WWW-Authenticate` header on 401 / 403 responses from
 * `/mcp/{slug}` points at this URL via `resource_metadata=`, so MCP
 * clients can discover the deployment's IdP + the precise scope
 * requirements for this server.
 *
 * Returns 404 when:
 *   - the server doesn't exist,
 *   - the server is `static_bearer` (no OAuth metadata to publish), or
 *   - OAUTH_ISSUER is unset.
 */
import { loadConfig } from "@/lib/config";
import { db } from "@/lib/db/client";
import { mcpServer } from "@/lib/db/schema";
import { eq } from "drizzle-orm";
import { resolveEffectiveScopes } from "@/lib/auth/oauth/resolve-scopes";
import { mcpEndpointFor } from "@/lib/mcp/mcp-servers";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ slug: string }> },
): Promise<Response> {
  const { slug } = await params;
  const config = loadConfig();
  if (!config.OAUTH_ISSUER) {
    return new Response("OAuth not configured on this deployment", { status: 404 });
  }

  const [row] = await db
    .select({
      authMode: mcpServer.authMode,
      requiredScopes: mcpServer.requiredScopes,
    })
    .from(mcpServer)
    .where(eq(mcpServer.slug, slug))
    .limit(1);
  if (!row || row.authMode !== "oauth") {
    return new Response("no oauth-mode MCP server with that slug", { status: 404 });
  }

  const audience = config.OAUTH_AUDIENCE ?? mcpEndpointFor(slug);
  const effective = resolveEffectiveScopes(row.requiredScopes, config.OAUTH_DEFAULT_SCOPES);

  const body = {
    resource: audience,
    authorization_servers: [config.OAUTH_ISSUER],
    bearer_methods_supported: ["header"],
    scopes_supported: effective,
  };
  return Response.json(body, { headers: { "cache-control": "no-store" } });
}

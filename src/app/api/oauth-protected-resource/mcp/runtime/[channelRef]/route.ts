/**
 * Per-resource RFC 9728 Protected Resource Metadata for an `enterprise_oauth`
 * service channel. The `WWW-Authenticate` header on 401 / 403 responses from
 * `/mcp/runtime/{channelRef}` points here via `resource_metadata=`, so an MCP
 * client discovers Ladan's embedded authorization server and the scopes this
 * resource requires.
 *
 * Returns 404 when the ref is unknown, the channel is `api_key` mode (no OAuth
 * metadata to publish), or enterprise-managed authorization is unconfigured.
 * The deployment-level document lives at
 * `/.well-known/oauth-protected-resource` (root PRM route).
 */
import { loadConfig } from "@/lib/config";
import { asIssuer } from "@/lib/auth/as/issuer";
import { resolveEffectiveScopes } from "@/lib/auth/oauth/resolve-scopes";
import { audienceForChannel, loadRuntimeChannelByRef } from "@/lib/runtime/resolve";

export const dynamic = "force-dynamic";

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ channelRef: string }> },
): Promise<Response> {
  const { channelRef } = await params;
  const config = loadConfig();

  const channel = await loadRuntimeChannelByRef(channelRef);
  if (!channel || channel.credentialMode !== "enterprise_oauth") {
    return new Response("no SSO channel with that ref", { status: 404 });
  }
  if (!config.IDJAG_TRUSTED_ISSUER && !config.OAUTH_ISSUER) {
    return new Response("Enterprise-managed authorization not configured on this deployment", {
      status: 404,
    });
  }

  // Same tri-state as configured endpoints had: NULL inherits the deployment
  // default scopes, an explicit empty array means no scope requirement.
  const body = {
    resource: audienceForChannel(channel.channelRef),
    authorization_servers: [asIssuer()],
    bearer_methods_supported: ["header"],
    scopes_supported: resolveEffectiveScopes(channel.requiredScopes, config.OAUTH_DEFAULT_SCOPES),
  };
  return Response.json(body, { headers: { "cache-control": "no-store" } });
}

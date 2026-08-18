/**
 * Deployment-root RFC 9728 Protected Resource Metadata, served at
 * `/.well-known/oauth-protected-resource` via a next.config.mjs rewrite.
 *
 * This is the URL a generic OAuth client probes first. Ladan's actual
 * protected resources are the per-channel runtime endpoints (each with its
 * own PRM at `/.well-known/oauth-protected-resource/mcp/runtime/{channelRef}`,
 * advertised via `WWW-Authenticate`), so the root document describes the
 * deployment as a whole: its embedded authorization server and the
 * deployment-default scopes. 404 when enterprise-managed authorization is
 * not configured — same gate as the AS metadata route.
 */
import { asIssuer } from "@/lib/auth/as/issuer";
import { loadConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const config = loadConfig();
  if (!config.IDJAG_TRUSTED_ISSUER && !config.OAUTH_ISSUER) {
    return new Response("Enterprise-managed authorization not configured on this deployment", {
      status: 404,
    });
  }

  const body = {
    resource: config.PUBLIC_BASE_URL.replace(/\/+$/, ""),
    authorization_servers: [asIssuer()],
    bearer_methods_supported: ["header"],
    scopes_supported: config.OAUTH_DEFAULT_SCOPES,
  };
  return Response.json(body, { headers: { "cache-control": "no-store" } });
}

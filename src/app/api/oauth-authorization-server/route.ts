/**
 * RFC 8414 Authorization Server Metadata for Ladan's embedded AS (the ID-JAG
 * token endpoint). Served at `/.well-known/oauth-authorization-server` via a
 * next.config.mjs rewrite, mirroring the Protected Resource Metadata routes.
 *
 * `authorization_grant_profiles_supported` advertising the `id-jag` profile is
 * how MCP clients detect enterprise-managed authorization (SEP-990); the
 * enterprise IdP also fetches this document when the operator registers Ladan
 * as a resource app and records the `token_endpoint`.
 *
 * Returns 404 when the deployment has no ID-JAG issuer configured — the AS
 * only exists for deployments using enterprise-managed auth.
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

  const issuer = asIssuer();
  const body = {
    issuer,
    token_endpoint: `${issuer}/api/oauth/token`,
    jwks_uri: `${issuer}/api/oauth/jwks`,
    grant_types_supported: ["urn:ietf:params:oauth:grant-type:jwt-bearer"],
    token_endpoint_auth_methods_supported: ["none"],
    response_types_supported: [],
    authorization_grant_profiles_supported: ["urn:ietf:params:oauth:grant-profile:id-jag"],
  };
  return Response.json(body, { headers: { "cache-control": "no-store" } });
}

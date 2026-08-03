/**
 * Public JWKS of the embedded authorization server — the keys that verify
 * access tokens minted at `/api/oauth/token`. Discovered exclusively through
 * the `jwks_uri` field of `/.well-known/oauth-authorization-server`, so no
 * dot-path rewrite is needed.
 */
import { ensureActiveSigningKey, localJwksDocument } from "@/lib/auth/as/keys";
import { loadConfig } from "@/lib/config";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const config = loadConfig();
  if (!config.IDJAG_TRUSTED_ISSUER && !config.OAUTH_ISSUER) {
    return new Response("Enterprise-managed authorization not configured on this deployment", {
      status: 404,
    });
  }
  // Idempotent: the IdP fetches this document at registration time, possibly
  // before the first token mint — an empty key set would fail registration.
  await ensureActiveSigningKey();
  const body = await localJwksDocument();
  return Response.json(body, { headers: { "cache-control": "no-store" } });
}

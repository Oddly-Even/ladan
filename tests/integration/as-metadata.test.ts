/**
 * Discovery surface of the embedded authorization server:
 *   - RFC 8414 metadata at /api/oauth-authorization-server (rewritten from
 *     /.well-known/oauth-authorization-server) advertises the jwt-bearer
 *     grant + the id-jag grant profile — the field MCP clients use to detect
 *     enterprise-managed authorization.
 *   - /api/oauth/jwks serves the active signing key's public JWK.
 *   - The per-slug PRM doc switches `authorization_servers` to the embedded
 *     AS for enterprise_oauth rows while plain oauth rows keep the external
 *     IdP (backward compatibility).
 *   - Everything 404s when neither IDJAG_TRUSTED_ISSUER nor OAUTH_ISSUER is
 *     configured.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { GET as asMetadata } from "@/app/api/oauth-authorization-server/route";
import { GET as asJwks } from "@/app/api/oauth/jwks/route";
import { GET as prmPerSlug } from "@/app/api/oauth-protected-resource/mcp/[slug]/route";
import { GET as prmConsolidated } from "@/app/api/oauth-protected-resource/route";
import { _resetSigningKeyCache } from "@/lib/auth/as/keys";
import { _resetDiscoveryCache } from "@/lib/auth/oauth/discovery";
import { _resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db/client";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const BASE_URL = "http://localhost:3001";
const IDP_ISSUER = "https://idp.example.test";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  _resetDiscoveryCache();
  _resetSigningKeyCache();
  process.env.PUBLIC_BASE_URL = BASE_URL;
  process.env.IDJAG_TRUSTED_ISSUER = IDP_ISSUER;
  delete process.env.OAUTH_ISSUER;
  _resetConfigCache();
  await db.execute(sql`TRUNCATE mcp_server RESTART IDENTITY CASCADE`);
});

afterEach(() => {
  delete process.env.IDJAG_TRUSTED_ISSUER;
  delete process.env.OAUTH_ISSUER;
  _resetConfigCache();
});

async function createServer(slug: string, mode: "oauth" | "enterprise_oauth") {
  return createMcpServerFromTemplate({
    slug,
    name: `AS metadata ${slug}`,
    templateId: "grounding",
    parameterValues: {
      organization_name: "Test",
      language: "en",
      timezone: "UTC",
      extra_context: "",
    },
    auth: { mode, requiredScopes: ["mcp:basic"] },
  });
}

describe("authorization server metadata", () => {
  it("serves RFC 8414 metadata advertising the id-jag grant profile", async () => {
    const res = await asMetadata();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.issuer).toBe(BASE_URL);
    expect(body.token_endpoint).toBe(`${BASE_URL}/api/oauth/token`);
    expect(body.jwks_uri).toBe(`${BASE_URL}/api/oauth/jwks`);
    expect(body.grant_types_supported).toEqual(["urn:ietf:params:oauth:grant-type:jwt-bearer"]);
    expect(body.authorization_grant_profiles_supported).toEqual([
      "urn:ietf:params:oauth:grant-profile:id-jag",
    ]);
    expect(body.token_endpoint_auth_methods_supported).toEqual(["none"]);
  });

  it("404s when neither IDJAG_TRUSTED_ISSUER nor OAUTH_ISSUER is configured", async () => {
    delete process.env.IDJAG_TRUSTED_ISSUER;
    _resetConfigCache();
    expect((await asMetadata()).status).toBe(404);
    expect((await asJwks()).status).toBe(404);
  });

  it("serves the active signing key's public JWK (auto-generated on first use)", async () => {
    const res = await asJwks();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { keys: Record<string, unknown>[] };
    expect(body.keys.length).toBeGreaterThanOrEqual(1);
    const key = body.keys[0]!;
    expect(key.kty).toBe("EC");
    expect(key.alg).toBe("ES256");
    expect(key.use).toBe("sig");
    expect(typeof key.kid).toBe("string");
    // Public half only — never the private scalar.
    expect(key.d).toBeUndefined();
  });
});

describe("PRM authorization_servers switch", () => {
  it("enterprise_oauth rows point at the embedded AS; oauth rows keep the external IdP", async () => {
    process.env.OAUTH_ISSUER = IDP_ISSUER;
    _resetConfigCache();
    const enterprise = await createServer("prm-enterprise", "enterprise_oauth");
    const external = await createServer("prm-external", "oauth");

    const entRes = await prmPerSlug(new Request(`${BASE_URL}/x`), {
      params: Promise.resolve({ slug: enterprise.slug }),
    });
    expect(entRes.status).toBe(200);
    const entBody = (await entRes.json()) as Record<string, unknown>;
    expect(entBody.authorization_servers).toEqual([BASE_URL]);
    expect(entBody.resource).toBe(`${BASE_URL}/mcp/${enterprise.slug}`);
    expect(entBody.scopes_supported).toEqual(["mcp:basic"]);

    const extRes = await prmPerSlug(new Request(`${BASE_URL}/x`), {
      params: Promise.resolve({ slug: external.slug }),
    });
    expect(extRes.status).toBe(200);
    const extBody = (await extRes.json()) as Record<string, unknown>;
    expect(extBody.authorization_servers).toEqual([IDP_ISSUER]);
  });

  it("consolidated PRM unions the issuers actually in use", async () => {
    process.env.OAUTH_ISSUER = IDP_ISSUER;
    _resetConfigCache();
    await createServer("prm-union-enterprise", "enterprise_oauth");
    await createServer("prm-union-external", "oauth");

    const res = await prmConsolidated();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { authorization_servers: string[] };
    expect(new Set(body.authorization_servers)).toEqual(new Set([IDP_ISSUER, BASE_URL]));
  });

  it("per-slug PRM works for enterprise rows without OAUTH_ISSUER", async () => {
    const enterprise = await createServer("prm-idjag-only", "enterprise_oauth");
    const res = await prmPerSlug(new Request(`${BASE_URL}/x`), {
      params: Promise.resolve({ slug: enterprise.slug }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.authorization_servers).toEqual([BASE_URL]);
  });
});

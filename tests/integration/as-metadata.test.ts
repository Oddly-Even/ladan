/**
 * Discovery surface of the embedded authorization server:
 *   - RFC 8414 metadata at /api/oauth-authorization-server (rewritten from
 *     /.well-known/oauth-authorization-server) advertises the jwt-bearer
 *     grant + the id-jag grant profile — the field MCP clients use to detect
 *     enterprise-managed authorization.
 *   - /api/oauth/jwks serves the active signing key's public JWK.
 *   - The runtime PRM doc (`/.well-known/oauth-protected-resource/mcp/
 *     runtime/{channelRef}`) points enterprise_oauth channels at the
 *     embedded AS with the channel's effective scopes.
 *   - Everything 404s when neither IDJAG_TRUSTED_ISSUER nor OAUTH_ISSUER is
 *     configured.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { GET as asMetadata } from "@/app/api/oauth-authorization-server/route";
import { GET as asJwks } from "@/app/api/oauth/jwks/route";
import { GET as prmRuntime } from "@/app/api/oauth-protected-resource/mcp/runtime/[channelRef]/route";
import { GET as prmRoot } from "@/app/api/oauth-protected-resource/route";
import { _resetSigningKeyCache } from "@/lib/auth/as/keys";
import { _resetDiscoveryCache } from "@/lib/auth/oauth/discovery";
import { _resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db/client";
import { createApiKey } from "@/lib/auth/api-keys";
import { attachServiceChannel, createService } from "@/lib/services/store";
import { runtimeEndpointFor } from "@/lib/runtime/urls";
import { serviceChannel } from "@/lib/db/schema";
import { closeQueueConnections } from "@/lib/queue/queues";
import { eq } from "drizzle-orm";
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
  await db.execute(sql`TRUNCATE service, service_channel, api_key RESTART IDENTITY CASCADE`);
});

afterEach(() => {
  delete process.env.IDJAG_TRUSTED_ISSUER;
  delete process.env.OAUTH_ISSUER;
  _resetConfigCache();
});

/** An SSO channel with an explicit scope override. */
async function createSsoChannel(slug: string, requiredScopes: string[] | null) {
  const grant = await createApiKey({ name: `AS metadata ${slug}`, surfaces: ["mcp"] });
  const svc = await createService({ slug, name: `AS metadata ${slug}` });
  const channel = await attachServiceChannel(svc.id, grant.id, slug, "managed_integration", {
    credentialMode: "enterprise_oauth",
  });
  await db.update(serviceChannel).set({ requiredScopes }).where(eq(serviceChannel.id, channel.id));
  return channel;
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

describe("root PRM (deployment-level)", () => {
  it("serves RFC 9728 metadata pointing at the embedded AS", async () => {
    process.env.OAUTH_DEFAULT_SCOPES = "ladan:read ladan:search";
    _resetConfigCache();
    const res = await prmRoot();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.resource).toBe(BASE_URL);
    expect(body.authorization_servers).toEqual([BASE_URL]);
    expect(body.bearer_methods_supported).toEqual(["header"]);
    expect(body.scopes_supported).toEqual(["ladan:read", "ladan:search"]);
    delete process.env.OAUTH_DEFAULT_SCOPES;
    _resetConfigCache();
  });

  it("404s when enterprise-managed authorization is not configured", async () => {
    delete process.env.IDJAG_TRUSTED_ISSUER;
    delete process.env.OAUTH_ISSUER;
    _resetConfigCache();
    const res = await prmRoot();
    expect(res.status).toBe(404);
  });
});

describe("runtime PRM (enterprise_oauth channels)", () => {
  it("points the channel at the embedded AS with its effective scopes", async () => {
    const channel = await createSsoChannel("prm-sso", ["mcp:basic"]);
    const res = await prmRuntime(new Request(`${BASE_URL}/x`), {
      params: Promise.resolve({ channelRef: channel.channelRef }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.authorization_servers).toEqual([BASE_URL]);
    expect(body.resource).toBe(runtimeEndpointFor(channel.channelRef));
    expect(body.scopes_supported).toEqual(["mcp:basic"]);
  });

  it("404s for api_key channels and unknown refs — no oracle for SSO surfaces", async () => {
    const grant = await createApiKey({ name: "prm-static", surfaces: ["mcp"] });
    const svc = await createService({ slug: "prm-static", name: "PRM static" });
    const staticChannel = await attachServiceChannel(svc.id, grant.id, "k", "direct_mcp", {});

    const staticRes = await prmRuntime(new Request(`${BASE_URL}/x`), {
      params: Promise.resolve({ channelRef: staticChannel.channelRef }),
    });
    expect(staticRes.status).toBe(404);

    const ghost = await prmRuntime(new Request(`${BASE_URL}/x`), {
      params: Promise.resolve({ channelRef: "no-such-ref" }),
    });
    expect(ghost.status).toBe(404);
  });

  it("works with IDJAG_TRUSTED_ISSUER alone (no OAUTH_ISSUER)", async () => {
    const channel = await createSsoChannel("prm-idjag-only", null);
    const res = await prmRuntime(new Request(`${BASE_URL}/x`), {
      params: Promise.resolve({ channelRef: channel.channelRef }),
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as Record<string, unknown>;
    expect(body.authorization_servers).toEqual([BASE_URL]);
  });
});

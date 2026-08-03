/**
 * Conformance tests for the embedded AS token endpoint (`/api/oauth/token`,
 * RFC 7523 jwt-bearer with an ID-JAG assertion):
 *   - happy path: minted token verifies against the local JWKS with the
 *     right iss/aud/sub/scope and an `at+jwt` typ header
 *   - the rejection matrix: wrong `typ` (the ID-token-confusion tripwire),
 *     wrong audience, untrusted issuer, expired assertion, replayed jti,
 *     client_id mismatch, unknown resource, foreign-key signature
 *   - scope-intersection narrowing when the IdP downscopes
 */
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify } from "jose";

import { POST as tokenEndpoint } from "@/app/api/oauth/token/route";
import { GET as asJwks } from "@/app/api/oauth/jwks/route";
import { _resetSigningKeyCache } from "@/lib/auth/as/keys";
import { _resetDiscoveryCache } from "@/lib/auth/oauth/discovery";
import { _resetConfigCache } from "@/lib/config";
import { db } from "@/lib/db/client";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { closeQueueConnections } from "@/lib/queue/queues";
import { startMockIdp, type MockIdp } from "../helpers/mock-idp";
import "@/mcp-templates";

const BASE_URL = "http://localhost:3001";
const CLIENT_ID = "requesting-app";

let idp: MockIdp;
let ipCounter = 0;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  _resetDiscoveryCache();
  _resetSigningKeyCache();
  idp = await startMockIdp();
  process.env.PUBLIC_BASE_URL = BASE_URL;
  process.env.IDJAG_TRUSTED_ISSUER = idp.issuer;
  process.env.OAUTH_DEFAULT_SCOPES = "";
  delete process.env.OAUTH_ISSUER;
  _resetConfigCache();
  await db.execute(sql`TRUNCATE mcp_server RESTART IDENTITY CASCADE`);
});

afterEach(async () => {
  await idp.close();
  delete process.env.IDJAG_TRUSTED_ISSUER;
  delete process.env.OAUTH_DEFAULT_SCOPES;
  _resetConfigCache();
});

async function createEnterpriseServer(slug: string, requiredScopes: string[] | null) {
  return createMcpServerFromTemplate({
    slug,
    name: `AS token ${slug}`,
    templateId: "grounding",
    parameterValues: {
      organization_name: "Test",
      language: "en",
      timezone: "UTC",
      extra_context: "",
    },
    auth: { mode: "enterprise_oauth", requiredScopes },
  });
}

function tokenRequest(params: Record<string, string>): Request {
  // Unique per-call source IP so the endpoint's per-IP rate limit never
  // couples tests in this worker's shared Redis DB.
  ipCounter += 1;
  return new Request(`${BASE_URL}/api/oauth/token`, {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "x-forwarded-for": `10.99.${Math.floor(ipCounter / 250)}.${(ipCounter % 250) + 1}`,
    },
    body: new URLSearchParams(params).toString(),
  });
}

function exchange(assertion: string, clientId = CLIENT_ID): Promise<Response> {
  return tokenEndpoint(
    tokenRequest({
      grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
      assertion,
      client_id: clientId,
    }),
  );
}

async function expectTokenError(res: Response, status: number, code: string): Promise<string> {
  expect(res.status).toBe(status);
  const body = (await res.json()) as { error: string; error_description?: string };
  expect(body.error).toBe(code);
  return body.error_description ?? "";
}

describe("token endpoint — happy path", () => {
  it("exchanges a valid ID-JAG for a Ladan-signed audience-restricted access token", async () => {
    const server = await createEnterpriseServer("token-happy", ["mcp:basic"]);
    const resource = `${BASE_URL}/mcp/${server.slug}`;
    const assertion = await idp.signIdJag({
      sub: "user-1",
      audience: BASE_URL,
      clientId: CLIENT_ID,
      resource,
      scope: "mcp:basic",
      email: "user-1@example.test",
    });

    const res = await exchange(assertion);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const body = (await res.json()) as {
      access_token: string;
      token_type: string;
      expires_in: number;
      scope: string;
    };
    expect(body.token_type).toBe("Bearer");
    expect(body.expires_in).toBe(300);
    expect(body.scope).toBe("mcp:basic");

    // The minted token verifies against the published local JWKS.
    const jwksBody = (await (await asJwks()).json()) as Parameters<typeof createLocalJWKSet>[0];
    const { payload } = await jwtVerify(body.access_token, createLocalJWKSet(jwksBody), {
      issuer: BASE_URL,
      audience: resource,
    });
    expect(payload.sub).toBe("user-1");
    expect(payload.scope).toBe("mcp:basic");
    expect((payload as { client_id?: string }).client_id).toBe(CLIENT_ID);
    expect((payload as { email?: string }).email).toBe("user-1@example.test");
    expect(decodeProtectedHeader(body.access_token).typ).toBe("at+jwt");
  });

  it("intersects assertion scope with the slug's effective scopes", async () => {
    const server = await createEnterpriseServer("token-scope-narrow", ["mcp:basic", "mcp:admin"]);
    const assertion = await idp.signIdJag({
      sub: "user-1",
      audience: BASE_URL,
      clientId: CLIENT_ID,
      resource: `${BASE_URL}/mcp/${server.slug}`,
      // IdP grants basic + something the slug never accepts.
      scope: "mcp:basic mcp:unrelated",
    });
    const res = await exchange(assertion);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { scope: string };
    expect(body.scope).toBe("mcp:basic");
  });

  it("grants the slug's effective scopes when the assertion carries no scope", async () => {
    const server = await createEnterpriseServer("token-scope-default", ["mcp:basic"]);
    const assertion = await idp.signIdJag({
      sub: "user-1",
      audience: BASE_URL,
      clientId: CLIENT_ID,
      resource: `${BASE_URL}/mcp/${server.slug}`,
    });
    const res = await exchange(assertion);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { scope: string }).scope).toBe("mcp:basic");
  });
});

describe("token endpoint — rejection matrix", () => {
  it("rejects a plain-JWT assertion (typ confusion tripwire)", async () => {
    const server = await createEnterpriseServer("token-typ", null);
    const assertion = await idp.signIdJag({
      sub: "user-1",
      audience: BASE_URL,
      clientId: CLIENT_ID,
      resource: `${BASE_URL}/mcp/${server.slug}`,
      typOverride: "JWT",
    });
    const desc = await expectTokenError(await exchange(assertion), 400, "invalid_grant");
    expect(desc).toContain("oauth-id-jag+jwt");
  });

  it("rejects an assertion with no typ header at all", async () => {
    const server = await createEnterpriseServer("token-no-typ", null);
    const assertion = await idp.signIdJag({
      sub: "user-1",
      audience: BASE_URL,
      clientId: CLIENT_ID,
      resource: `${BASE_URL}/mcp/${server.slug}`,
      typOverride: null,
    });
    await expectTokenError(await exchange(assertion), 400, "invalid_grant");
  });

  it("rejects an assertion addressed to the resource instead of the AS issuer", async () => {
    const server = await createEnterpriseServer("token-aud", null);
    const resource = `${BASE_URL}/mcp/${server.slug}`;
    const assertion = await idp.signIdJag({
      sub: "user-1",
      audience: resource, // wrong: must be the AS issuer
      clientId: CLIENT_ID,
      resource,
    });
    await expectTokenError(await exchange(assertion), 400, "invalid_grant");
  });

  it("rejects an assertion from an untrusted issuer", async () => {
    const server = await createEnterpriseServer("token-iss", null);
    const assertion = await idp.signIdJag({
      sub: "user-1",
      audience: BASE_URL,
      clientId: CLIENT_ID,
      resource: `${BASE_URL}/mcp/${server.slug}`,
      issuerOverride: "https://rogue.example.test",
    });
    await expectTokenError(await exchange(assertion), 400, "invalid_grant");
  });

  it("rejects an expired assertion", async () => {
    const server = await createEnterpriseServer("token-exp", null);
    const assertion = await idp.signIdJag({
      sub: "user-1",
      audience: BASE_URL,
      clientId: CLIENT_ID,
      resource: `${BASE_URL}/mcp/${server.slug}`,
      expiresInSeconds: -120,
    });
    const desc = await expectTokenError(await exchange(assertion), 400, "invalid_grant");
    expect(desc).toContain("expired");
  });

  it("rejects a replayed assertion (single-use jti)", async () => {
    const server = await createEnterpriseServer("token-replay", null);
    const assertion = await idp.signIdJag({
      sub: "user-1",
      audience: BASE_URL,
      clientId: CLIENT_ID,
      resource: `${BASE_URL}/mcp/${server.slug}`,
    });
    expect((await exchange(assertion)).status).toBe(200);
    const desc = await expectTokenError(await exchange(assertion), 400, "invalid_grant");
    expect(desc).toContain("redeemed");
  });

  it("rejects an assertion without a jti", async () => {
    const server = await createEnterpriseServer("token-no-jti", null);
    const assertion = await idp.signIdJag({
      sub: "user-1",
      audience: BASE_URL,
      clientId: CLIENT_ID,
      resource: `${BASE_URL}/mcp/${server.slug}`,
      jti: null,
    });
    await expectTokenError(await exchange(assertion), 400, "invalid_grant");
  });

  it("rejects a client_id mismatch between POST param and assertion claim", async () => {
    const server = await createEnterpriseServer("token-client", null);
    const assertion = await idp.signIdJag({
      sub: "user-1",
      audience: BASE_URL,
      clientId: CLIENT_ID,
      resource: `${BASE_URL}/mcp/${server.slug}`,
    });
    await expectTokenError(await exchange(assertion, "someone-else"), 401, "invalid_client");
  });

  it("rejects a resource that maps to no enterprise_oauth server", async () => {
    const assertion = await idp.signIdJag({
      sub: "user-1",
      audience: BASE_URL,
      clientId: CLIENT_ID,
      resource: `${BASE_URL}/mcp/no-such-server`,
    });
    const desc = await expectTokenError(await exchange(assertion), 400, "invalid_grant");
    expect(desc).toContain("invalid_target");
  });

  it("rejects a resource that is a plain oauth server (not enterprise-managed)", async () => {
    const server = await createMcpServerFromTemplate({
      slug: "token-plain-oauth",
      name: "Plain oauth",
      templateId: "grounding",
      parameterValues: {
        organization_name: "Test",
        language: "en",
        timezone: "UTC",
        extra_context: "",
      },
      auth: { mode: "oauth" },
    });
    const assertion = await idp.signIdJag({
      sub: "user-1",
      audience: BASE_URL,
      clientId: CLIENT_ID,
      resource: `${BASE_URL}/mcp/${server.slug}`,
    });
    await expectTokenError(await exchange(assertion), 400, "invalid_grant");
  });

  it("rejects an assertion signed by a key outside the IdP's JWKS", async () => {
    const server = await createEnterpriseServer("token-foreign", null);
    const assertion = await idp.signWithForeignKey({
      sub: "user-1",
      audience: BASE_URL,
      typOverride: "oauth-id-jag+jwt",
      extraClaims: {
        client_id: CLIENT_ID,
        resource: `${BASE_URL}/mcp/${server.slug}`,
        jti: crypto.randomUUID(),
      },
    });
    await expectTokenError(await exchange(assertion), 400, "invalid_grant");
  });

  it("rejects unsupported grant types and missing parameters", async () => {
    await expectTokenError(
      await tokenEndpoint(
        tokenRequest({ grant_type: "authorization_code", assertion: "x", client_id: CLIENT_ID }),
      ),
      400,
      "unsupported_grant_type",
    );
    await expectTokenError(
      await tokenEndpoint(
        tokenRequest({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          client_id: CLIENT_ID,
        }),
      ),
      400,
      "invalid_request",
    );
  });
});

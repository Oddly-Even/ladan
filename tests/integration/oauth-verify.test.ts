/**
 * Generic OAuth verifier coverage. Spins a real (localhost) IdP with a
 * per-test RS256 keypair, drives the verifier through happy + every
 * failure mode, and asserts the typed `OAuthVerificationError.code`
 * the route handler maps to `WWW-Authenticate`.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SignJWT } from "jose";
import { startMockIdp, type MockIdp } from "../helpers/mock-idp";
import { verifyJwt } from "@/lib/auth/oauth/verify";
import { _resetDiscoveryCache } from "@/lib/auth/oauth/discovery";
import { OAuthVerificationError, type DeploymentOAuthConfig } from "@/lib/auth/oauth/types";

const AUDIENCE = "http://localhost:3001/mcp/test";

let idp: MockIdp;
let config: DeploymentOAuthConfig;

beforeEach(async () => {
  _resetDiscoveryCache();
  idp = await startMockIdp();
  config = {
    issuer: idp.issuer,
    jwksUri: null,
    audienceOverride: null,
    defaultScopes: [],
    clockToleranceSeconds: 30,
    rolesClaim: "",
    groupsClaim: "",
  };
});

afterEach(async () => {
  await idp.close();
});

describe("verifyJwt", () => {
  it("returns a CallerIdentity for a valid token", async () => {
    const token = await idp.signToken({
      sub: "user-1",
      audience: AUDIENCE,
      email: "alice@example.com",
      name: "Alice Andersson",
    });
    const identity = await verifyJwt({
      token,
      audience: AUDIENCE,
      effectiveRequiredScopes: [],
      config,
    });
    expect(identity.sub).toBe("user-1");
    expect(identity.email).toBe("alice@example.com");
    expect(identity.name).toBe("Alice Andersson");
    expect(identity.issuer).toBe(idp.issuer);
    // A verified JWT is the spoof-proof tier.
    expect(identity.assurance).toBe("verified");
    expect(identity.source).toBe("oauth");
    // No claim path configured → roles/groups stay empty.
    expect(identity.roles).toEqual([]);
    expect(identity.groups).toEqual([]);
    expect(identity.tenant).toBeNull();
  });

  it("extracts roles/groups from the configured claim paths (nested + array)", async () => {
    const token = await idp.signToken({
      sub: "user-1",
      audience: AUDIENCE,
      extraClaims: {
        // Keycloak-style nested roles, plus a flat groups array.
        realm_access: { roles: ["hr-admin", "employee", "hr-admin"] },
        groups: ["socialtjanst", "bygglov"],
      },
    });
    const identity = await verifyJwt({
      token,
      audience: AUDIENCE,
      effectiveRequiredScopes: [],
      config: { ...config, rolesClaim: "realm_access.roles", groupsClaim: "groups" },
    });
    // Deduped, order preserved.
    expect(identity.roles).toEqual(["hr-admin", "employee"]);
    expect(identity.groups).toEqual(["socialtjanst", "bygglov"]);
  });

  it("rejects a token signed with a non-published key (invalid_token)", async () => {
    const token = await idp.signWithForeignKey({
      sub: "user-1",
      audience: AUDIENCE,
    });
    await expect(
      verifyJwt({ token, audience: AUDIENCE, effectiveRequiredScopes: [], config }),
    ).rejects.toMatchObject({
      name: "OAuthVerificationError",
      code: "invalid_token",
    });
  });

  it("rejects a token issued by a different issuer (invalid_issuer)", async () => {
    const token = await idp.signToken({
      sub: "user-1",
      audience: AUDIENCE,
      issuerOverride: "https://attacker.example",
    });
    await expect(
      verifyJwt({ token, audience: AUDIENCE, effectiveRequiredScopes: [], config }),
    ).rejects.toMatchObject({ code: "invalid_issuer" });
  });

  it("rejects a token whose audience doesn't match (invalid_audience)", async () => {
    const token = await idp.signToken({
      sub: "user-1",
      audience: "http://other.example/mcp/other",
    });
    await expect(
      verifyJwt({ token, audience: AUDIENCE, effectiveRequiredScopes: [], config }),
    ).rejects.toMatchObject({ code: "invalid_audience" });
  });

  it("rejects an expired token (expired)", async () => {
    const token = await idp.signToken({
      sub: "user-1",
      audience: AUDIENCE,
      expiresInSeconds: -60,
    });
    await expect(
      verifyJwt({ token, audience: AUDIENCE, effectiveRequiredScopes: [], config }),
    ).rejects.toMatchObject({ code: "expired" });
  });

  it("rejects when a required scope is missing (insufficient_scope)", async () => {
    const token = await idp.signToken({
      sub: "user-1",
      audience: AUDIENCE,
      scope: "mcp:basic",
    });
    try {
      await verifyJwt({
        token,
        audience: AUDIENCE,
        effectiveRequiredScopes: ["mcp:basic", "mcp:admin"],
        config,
      });
      expect.fail("expected insufficient_scope");
    } catch (err) {
      expect(err).toBeInstanceOf(OAuthVerificationError);
      const oerr = err as OAuthVerificationError;
      expect(oerr.code).toBe("insufficient_scope");
      expect(oerr.missingScopes).toEqual(["mcp:admin"]);
    }
  });

  it("accepts `scope` as a space-delimited string", async () => {
    const token = await idp.signToken({
      sub: "user-1",
      audience: AUDIENCE,
      scope: "mcp:basic mcp:advanced",
    });
    const id = await verifyJwt({
      token,
      audience: AUDIENCE,
      effectiveRequiredScopes: ["mcp:advanced"],
      config,
    });
    expect(id.scopes).toContain("mcp:advanced");
  });

  it("accepts `scope` as an array", async () => {
    const token = await idp.signToken({
      sub: "user-1",
      audience: AUDIENCE,
      scope: ["mcp:basic", "mcp:advanced"],
    });
    const id = await verifyJwt({
      token,
      audience: AUDIENCE,
      effectiveRequiredScopes: ["mcp:basic"],
      config,
    });
    expect(id.scopes).toContain("mcp:basic");
  });

  it("rejects an unsupported algorithm (HS256 must not be accepted)", async () => {
    // Sign with HS256 + a symmetric secret. jose's `jwtVerify` will reject
    // the alg upfront because our `algorithms` allowlist doesn't include
    // it, so the asymmetric JWKS isn't even consulted.
    const secret = new TextEncoder().encode(
      "a-test-only-symmetric-secret-key-32-bytes-long-padding",
    );
    const token = await new SignJWT({})
      .setProtectedHeader({ alg: "HS256", kid: "test-key-1" })
      .setIssuer(idp.issuer)
      .setAudience(AUDIENCE)
      .setSubject("user-1")
      .setIssuedAt()
      .setExpirationTime("60s")
      .sign(secret);
    await expect(
      verifyJwt({ token, audience: AUDIENCE, effectiveRequiredScopes: [], config }),
    ).rejects.toMatchObject({ code: "invalid_token" });
  });

  it("rejects when the JWT has no kid that matches the JWKS", async () => {
    const token = await idp.signToken({
      sub: "user-1",
      audience: AUDIENCE,
      kidOverride: "no-such-key",
    });
    await expect(
      verifyJwt({ token, audience: AUDIENCE, effectiveRequiredScopes: [], config }),
    ).rejects.toMatchObject({ code: "invalid_token" });
  });
});

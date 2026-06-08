/**
 * Mock OIDC IdP for OAuth resource-server tests. Spins a localhost HTTP
 * server on an ephemeral port that exposes a minimal but real OIDC
 * discovery surface (`/.well-known/openid-configuration` + `/jwks`),
 * plus a `signToken` closure that mints JWTs against a per-test RS256
 * keypair.
 *
 * Tests treat the returned `issuer` as a real IdP URL — `jose` discovers
 * it via the same code path it uses against production IdPs, so the
 * verifier integration we're testing is genuinely end-to-end.
 */
import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";
import { generateKeyPair, SignJWT, exportJWK, type KeyObject } from "jose";

export type MockIdpClaims = {
  sub: string;
  audience: string | string[];
  email?: string;
  name?: string;
  preferredUsername?: string;
  /** RFC 6749 space-delimited string, OR an array (some IdPs emit either). */
  scope?: string | string[];
  /** Override the JWT's `iss` claim (defaults to the IdP's `issuer`). */
  issuerOverride?: string;
  /** Seconds until expiry; default 300. Use negative values for "already expired". */
  expiresInSeconds?: number;
  /** Override the `kid` header (e.g. to test missing-kid handling). */
  kidOverride?: string | null;
  /** Override the `alg` header (e.g. to test rejected algorithms). */
  algOverride?: string;
  /** Arbitrary extra claims (e.g. `roles`, `groups`, `realm_access`) for claim-path tests. */
  extraClaims?: Record<string, unknown>;
};

export type MockIdp = {
  issuer: string;
  jwksUrl: string;
  signToken: (claims: MockIdpClaims) => Promise<string>;
  /** Sign a token with a fresh keypair NOT served by /jwks — for bad-sig tests. */
  signWithForeignKey: (claims: MockIdpClaims) => Promise<string>;
  close: () => Promise<void>;
};

const DEFAULT_KID = "test-key-1";

export async function startMockIdp(): Promise<MockIdp> {
  const { publicKey, privateKey } = await generateKeyPair("RS256", { extractable: true });
  const publicJwk = await exportJWK(publicKey as KeyObject);
  publicJwk.kid = DEFAULT_KID;
  publicJwk.use = "sig";
  publicJwk.alg = "RS256";

  const server: Server = createServer((req, res) => {
    const url = req.url ?? "/";
    if (url === "/.well-known/openid-configuration") {
      const port = (server.address() as AddressInfo).port;
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          issuer: `http://127.0.0.1:${port}`,
          jwks_uri: `http://127.0.0.1:${port}/jwks`,
          response_types_supported: ["code"],
          subject_types_supported: ["public"],
          id_token_signing_alg_values_supported: ["RS256"],
        }),
      );
      return;
    }
    if (url === "/jwks") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ keys: [publicJwk] }));
      return;
    }
    res.writeHead(404, { "Content-Type": "text/plain" });
    res.end("not found");
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = (server.address() as AddressInfo).port;
  const issuer = `http://127.0.0.1:${port}`;
  const jwksUrl = `${issuer}/jwks`;

  async function signWith(
    key: KeyObject,
    kid: string | null,
    claims: MockIdpClaims,
  ): Promise<string> {
    const builder = new SignJWT({
      ...(claims.extraClaims ?? {}),
      ...(claims.email !== undefined ? { email: claims.email } : {}),
      ...(claims.name !== undefined ? { name: claims.name } : {}),
      ...(claims.preferredUsername !== undefined
        ? { preferred_username: claims.preferredUsername }
        : {}),
      ...(claims.scope !== undefined ? { scope: claims.scope } : {}),
    });
    const header: { alg: string; kid?: string } = { alg: claims.algOverride ?? "RS256" };
    if (kid !== null) header.kid = kid;
    builder.setProtectedHeader(header);
    builder.setIssuer(claims.issuerOverride ?? issuer);
    builder.setAudience(claims.audience);
    builder.setSubject(claims.sub);
    builder.setIssuedAt();
    const exp = claims.expiresInSeconds ?? 300;
    builder.setExpirationTime(`${exp}s`);
    return builder.sign(key);
  }

  return {
    issuer,
    jwksUrl,
    signToken: (claims) =>
      signWith(privateKey as KeyObject, claims.kidOverride ?? DEFAULT_KID, claims),
    signWithForeignKey: async (claims) => {
      const foreign = await generateKeyPair("RS256", { extractable: true });
      return signWith(foreign.privateKey as KeyObject, claims.kidOverride ?? DEFAULT_KID, claims);
    },
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}

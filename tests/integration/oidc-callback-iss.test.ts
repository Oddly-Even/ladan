/**
 * RFC 9207 `iss` validation on the operator OIDC login callback.
 *
 * The callback must compare the `iss` authorization-response parameter
 * against the issuer stashed (encrypted) by `/api/auth/oidc/start` and
 * refuse the code exchange on mismatch or absence — the mix-up-attack gate.
 * The IdP-facing half of the oidc module is stubbed (no network); the state
 * cookie, route logic, and user upsert are real.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { encryptString } from "@/lib/crypto/encryption";

const cookieStore = new Map<string, string>();

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      cookieStore.has(name) ? { name, value: cookieStore.get(name)! } : undefined,
  }),
}));

const exchangeCodeForTokens = vi.fn();
const verifyIdToken = vi.fn();

vi.mock("@/lib/auth/oidc", () => ({
  loadOperatorIdpConfig: () => ({
    issuer: "https://idp.example.test",
    clientId: "ladan-operator",
    clientSecret: null,
    scopes: ["openid", "ladan:admin"],
    jwksUriOverride: undefined,
  }),
  operatorRedirectUri: () => "https://ladan.example.test/api/auth/oidc/callback",
  exchangeCodeForTokens: (...args: unknown[]) => exchangeCodeForTokens(...args),
  verifyIdToken: (...args: unknown[]) => verifyIdToken(...args),
}));

import { GET as callback } from "@/app/api/auth/oidc/callback/route";
import { OIDC_STATE_COOKIE } from "@/app/api/auth/oidc/start/route";

const EXPECTED_ISS = "https://idp.example.test";

function setStateCookie(issuer: string | undefined) {
  const blob = encryptString(
    JSON.stringify({ state: "state-123", codeVerifier: "verifier-abc", issuer }),
  );
  cookieStore.set(OIDC_STATE_COOKIE, blob.toString("base64url"));
}

function callbackRequest(params: Record<string, string>): Request {
  const url = new URL("https://ladan.example.test/api/auth/oidc/callback");
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return new Request(url);
}

beforeEach(async () => {
  cookieStore.clear();
  exchangeCodeForTokens.mockReset();
  verifyIdToken.mockReset();
  exchangeCodeForTokens.mockResolvedValue({ idToken: "stub-id-token" });
  verifyIdToken.mockResolvedValue({
    sub: "user-1",
    issuer: EXPECTED_ISS,
    email: "operator@example.test",
    name: "Operator",
    scopes: ["ladan:admin"],
  });
  await db.execute(sql`TRUNCATE "user" RESTART IDENTITY CASCADE`);
});

afterAll(() => {
  vi.restoreAllMocks();
});

describe("OIDC callback iss validation (RFC 9207)", () => {
  it("accepts a matching iss and completes the login", async () => {
    setStateCookie(EXPECTED_ISS);
    const res = await callback(
      callbackRequest({ code: "code-1", state: "state-123", iss: EXPECTED_ISS }),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).not.toContain("error=");
    expect(exchangeCodeForTokens).toHaveBeenCalledTimes(1);
  });

  it("rejects a mismatched iss before any code exchange", async () => {
    setStateCookie(EXPECTED_ISS);
    const res = await callback(
      callbackRequest({ code: "code-1", state: "state-123", iss: "https://evil.example.test" }),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("error=idp_callback_failed");
    expect(exchangeCodeForTokens).not.toHaveBeenCalled();
  });

  it("rejects a missing iss before any code exchange", async () => {
    setStateCookie(EXPECTED_ISS);
    const res = await callback(callbackRequest({ code: "code-1", state: "state-123" }));
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("error=idp_callback_failed");
    expect(exchangeCodeForTokens).not.toHaveBeenCalled();
  });
});

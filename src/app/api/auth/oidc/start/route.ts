/**
 * `GET /api/auth/oidc/start` — kick off the operator OIDC login.
 *
 * Generates state + PKCE material, stashes it in a short-lived encrypted
 * cookie, and redirects to the IdP's `/authorize`. The callback at
 * `/api/auth/oidc/callback` reads the same cookie to validate the
 * round-trip + exchange the code.
 */
import { NextResponse } from "next/server";
import { encryptString } from "@/lib/crypto/encryption";
import { cookieSecure } from "@/lib/auth/session";
import {
  buildAuthorizeUrl,
  buildPkceMaterial,
  loadOperatorIdpConfig,
  operatorRedirectUri,
} from "@/lib/auth/oidc";

export const dynamic = "force-dynamic";

export const OIDC_STATE_COOKIE = "ladan_oidc_state";
const STATE_COOKIE_MAX_AGE_SECONDS = 10 * 60; // 10 minutes

export async function GET() {
  const config = loadOperatorIdpConfig();
  if (!config) {
    return NextResponse.json({ error: "idp_not_configured" }, { status: 400 });
  }

  const { state, codeVerifier, codeChallenge } = buildPkceMaterial();
  const redirectUri = operatorRedirectUri();
  const authorizeUrl = await buildAuthorizeUrl({
    config,
    redirectUri,
    state,
    codeChallenge,
  });

  // The issuer is stashed with the round-trip state so the callback validates
  // the RFC 9207 `iss` response parameter against the issuer this flow was
  // actually started against, not whatever the env says at callback time.
  const stateBlob = encryptString(JSON.stringify({ state, codeVerifier, issuer: config.issuer }));
  const res = NextResponse.redirect(authorizeUrl, { status: 302 });
  res.cookies.set({
    name: OIDC_STATE_COOKIE,
    value: stateBlob.toString("base64url"),
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure(),
    path: "/",
    maxAge: STATE_COOKIE_MAX_AGE_SECONDS,
  });
  return res;
}

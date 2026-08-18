/**
 * `GET /api/auth/oidc/callback` — finish the operator OIDC login.
 *
 * Reads the state cookie set by `/api/auth/oidc/start`, validates the
 * inbound `state` parameter matches, exchanges the auth code for tokens,
 * verifies the id_token (audience = client_id, requires `ladan:admin`
 * scope), upserts a `source='idp'` user, and sets the session cookie.
 *
 * On any failure we redirect to `/login?error=<code>` so the form can
 * surface a localized message — keeping the JSON 401 / 403 path off the
 * browser's top-level navigation.
 */
import { NextResponse } from "next/server";
import { cookies } from "next/headers";
import { decryptString } from "@/lib/crypto/encryption";
import { SESSION_COOKIE, cookieSecure, makeSession } from "@/lib/auth/session";
import {
  exchangeCodeForTokens,
  loadOperatorIdpConfig,
  operatorRedirectUri,
  verifyIdToken,
} from "@/lib/auth/oidc";
import { OperatorScopeMissingError, touchLastLogin, upsertIdpUser } from "@/lib/auth/users";
import { OIDC_STATE_COOKIE } from "../start/route";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

function redirectToLogin(requestUrl: string, reason: string): NextResponse {
  // Resolve against the inbound request URL so the redirect keeps the
  // deployment's own host (NextResponse.redirect refuses relative URLs).
  const url = new URL("/login", requestUrl);
  url.searchParams.set("error", reason);
  return NextResponse.redirect(url, { status: 302 });
}

export async function GET(request: Request) {
  const config = loadOperatorIdpConfig();
  if (!config) return redirectToLogin(request.url, "idp_not_configured");

  const url = new URL(request.url);
  const code = url.searchParams.get("code");
  const state = url.searchParams.get("state");
  const idpError = url.searchParams.get("error");
  if (idpError) {
    logger.warn({ idpError }, "oidc: IdP redirected with error");
    return redirectToLogin(request.url, "idp_callback_failed");
  }
  if (!code || !state) return redirectToLogin(request.url, "idp_callback_failed");

  const jar = await cookies();
  const stateCookie = jar.get(OIDC_STATE_COOKIE);
  if (!stateCookie) return redirectToLogin(request.url, "idp_callback_failed");

  let stashed: { state: string; codeVerifier: string; issuer: string };
  try {
    const json = decryptString(Buffer.from(stateCookie.value, "base64url"));
    stashed = JSON.parse(json) as { state: string; codeVerifier: string; issuer: string };
  } catch {
    return redirectToLogin(request.url, "idp_callback_failed");
  }
  if (stashed.state !== state) {
    return redirectToLogin(request.url, "idp_callback_failed");
  }
  // RFC 9207: the authorization response carries `iss`; it must match the
  // issuer the flow was started against. Required unconditionally — an IdP
  // that omits it is unsupported (mix-up-attack surface otherwise).
  const issParam = url.searchParams.get("iss");
  if (issParam !== stashed.issuer) {
    logger.warn({ issParam, expected: stashed.issuer }, "oidc: iss mismatch on callback");
    return redirectToLogin(request.url, "idp_callback_failed");
  }

  let userPublic: Awaited<ReturnType<typeof upsertIdpUser>>;
  try {
    const tokens = await exchangeCodeForTokens({
      config,
      redirectUri: operatorRedirectUri(),
      code,
      codeVerifier: stashed.codeVerifier,
    });
    const identity = await verifyIdToken({ config, idToken: tokens.idToken });
    userPublic = await upsertIdpUser({
      sub: identity.sub,
      issuer: identity.issuer,
      email: identity.email,
      name: identity.name,
      scopes: identity.scopes,
    });
  } catch (err) {
    if (err instanceof OperatorScopeMissingError) {
      logger.warn({ scopes: err.scopes }, "oidc: missing ladan:admin scope");
      const res = redirectToLogin(request.url, "scope_missing");
      // Clear the state cookie so a retry doesn't get stuck.
      res.cookies.delete(OIDC_STATE_COOKIE);
      return res;
    }
    logger.warn({ err }, "oidc: callback failed");
    const res = redirectToLogin(request.url, "idp_callback_failed");
    res.cookies.delete(OIDC_STATE_COOKIE);
    return res;
  }

  void touchLastLogin(userPublic.id);

  const session = makeSession({
    userId: userPublic.id,
    issuer: "oidc",
    mustChangeCredentials: false,
  });
  const res = NextResponse.redirect(new URL("/", request.url), { status: 302 });
  res.cookies.set({
    name: SESSION_COOKIE,
    value: session.value,
    httpOnly: true,
    sameSite: "lax",
    secure: cookieSecure(),
    path: "/",
    maxAge: session.maxAgeSeconds,
  });
  res.cookies.delete(OIDC_STATE_COOKIE);
  return res;
}

/**
 * Cookie-based session for the operator UI. The cookie body is an encrypted
 * JSON blob using the same AES-256-GCM module that wraps provider API keys —
 * saves us a separate key + a separate dependency.
 *
 * Phase 2 shape: the cookie carries the operator's `user.id` plus the auth
 * issuer (`local` for username/password, `oidc` for IdP-provisioned users).
 * `mustChangeCredentials` is mirrored from the user row at login time; the
 * proxy middleware uses it to force the bootstrap user through
 * `/login/change-credentials` before letting them touch the rest of the UI.
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { decryptString, encryptString } from "@/lib/crypto/encryption";

export const SESSION_COOKIE = "ladan_session";
const DEFAULT_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 days

/**
 * Whether auth cookies carry the `Secure` attribute. `COOKIE_SECURE`
 * (`true`/`false`) overrides; otherwise it follows `NODE_ENV === "production"`.
 * The override exists for deployments where transport security and NODE_ENV
 * disagree — e.g. a production build trialled over plain HTTP on a LAN
 * (`COOKIE_SECURE=false`, or the session cookie never sticks), or a dev build
 * exposed behind TLS (`COOKIE_SECURE=true`). Read straight off process.env —
 * this also runs in the proxy middleware, outside the zod config loader.
 */
export function cookieSecure(): boolean {
  const v = process.env.COOKIE_SECURE;
  if (v === "true" || v === "1") return true;
  if (v === "false" || v === "0") return false;
  return process.env.NODE_ENV === "production";
}

export type SessionIssuer = "local" | "oidc";

export type SessionData = {
  userId: string;
  issuer: SessionIssuer;
  mustChangeCredentials: boolean;
  issuedAt: number;
  expiresAt: number;
};

export function encodeSession(data: SessionData): string {
  const blob = encryptString(JSON.stringify(data));
  return blob.toString("base64url");
}

export function decodeSession(cookieValue: string): SessionData | null {
  try {
    const blob = Buffer.from(cookieValue, "base64url");
    const json = decryptString(blob);
    const data = JSON.parse(json) as Partial<SessionData>;
    if (typeof data.userId !== "string" || data.userId.length === 0) return null;
    if (data.issuer !== "local" && data.issuer !== "oidc") return null;
    if (typeof data.expiresAt !== "number" || data.expiresAt < Date.now()) return null;
    // In dev, the credential-change gate is a nuisance for the admin/admin
    // bootstrap user. Coerce the flag to false so existing sessions don't
    // need to be re-issued after `ensureBootstrapUser` heals the DB row.
    const mustChangeCredentials =
      process.env.NODE_ENV === "development" ? false : !!data.mustChangeCredentials;
    return {
      userId: data.userId,
      issuer: data.issuer,
      mustChangeCredentials,
      issuedAt: typeof data.issuedAt === "number" ? data.issuedAt : Date.now(),
      expiresAt: data.expiresAt,
    };
  } catch {
    return null;
  }
}

export function makeSession(input: {
  userId: string;
  issuer: SessionIssuer;
  mustChangeCredentials?: boolean;
  maxAgeSeconds?: number;
}): { value: string; data: SessionData; maxAgeSeconds: number } {
  const now = Date.now();
  const maxAgeSeconds = input.maxAgeSeconds ?? DEFAULT_MAX_AGE_SECONDS;
  const data: SessionData = {
    userId: input.userId,
    issuer: input.issuer,
    mustChangeCredentials: input.mustChangeCredentials ?? false,
    issuedAt: now,
    expiresAt: now + maxAgeSeconds * 1000,
  };
  return { value: encodeSession(data), data, maxAgeSeconds };
}

/** Read + verify the current request's session cookie. Server-component / server-action safe. */
export async function getSession(): Promise<SessionData | null> {
  const jar = await cookies();
  const c = jar.get(SESSION_COOKIE);
  if (!c) return null;
  return decodeSession(c.value);
}

/** Like `getSession`, but redirects to /login when no valid session. */
export async function requireSession(): Promise<SessionData> {
  const s = await getSession();
  if (!s) redirect("/login");
  return s;
}

/**
 * REST-API gate: returns a 401 JSON response when no valid session
 * cookie is present, otherwise returns null so the route continues.
 * Replacement for the deleted `requireAdmin(request)` — scripts that
 * previously used `Bearer ADMIN_SECRET` now log in via
 * `POST /api/auth/login` and carry the session cookie on follow-ups.
 */
export async function requireSessionApi(): Promise<{
  session: SessionData | null;
  denied: NextResponse | null;
}> {
  const session = await getSession();
  if (!session) {
    return {
      session: null,
      denied: NextResponse.json({ error: "unauthenticated" }, { status: 401 }),
    };
  }
  if (session.mustChangeCredentials) {
    return {
      session,
      denied: NextResponse.json(
        { error: "must_change_credentials", message: "complete /login/change-credentials first" },
        { status: 403 },
      ),
    };
  }
  return { session, denied: null };
}

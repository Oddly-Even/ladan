/**
 * Cookie-based session for the operator UI. The cookie body is an encrypted
 * JSON blob using the same AES-256-GCM module that wraps provider API keys
 * — saves us a separate key + a separate dependency.
 *
 * Phase 1: one operator identity ("operator"), authenticated by knowing the
 * `ADMIN_SECRET`. Phase 2 OIDC will swap the login validator + the
 * `subject`/`issuer` shape; the rest of the call sites (`getSession`,
 * `requireSession`) stay the same.
 */
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { decryptString, encryptString } from "@/lib/crypto/encryption";

export const SESSION_COOKIE = "eneo_knowledge_session";
const DEFAULT_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 days

export type SessionData = {
  subject: string;
  issuer: "admin-secret" | "oidc";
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
    const data = JSON.parse(json) as SessionData;
    if (typeof data.expiresAt !== "number" || data.expiresAt < Date.now()) return null;
    return data;
  } catch {
    return null;
  }
}

export function makeSession(
  subject: string,
  issuer: SessionData["issuer"],
  maxAgeSeconds: number = DEFAULT_MAX_AGE_SECONDS,
): { value: string; data: SessionData; maxAgeSeconds: number } {
  const now = Date.now();
  const data: SessionData = {
    subject,
    issuer,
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

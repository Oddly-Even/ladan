/**
 * Short-lived, server-signed session token for a public completion endpoint
 * (`/api/public-chat/[slug]/session` mints, `.../chat` verifies). The marketing
 * site holds no secrets; this token is all it carries between the two calls.
 *
 * Encrypted with the app AES-GCM key, so it is opaque AND tamper-evident: the
 * client cannot read or forge `endpointId`/`endpointSlug`, which bind the token
 * to one endpoint. The chat route additionally asserts the slug matches.
 */
import { randomUUID } from "node:crypto";
import { encryptString, decryptString } from "@/lib/crypto/encryption";

export type PublicChatToken = {
  endpointId: string;
  endpointSlug: string;
  /** Threaded to MCP tools as `extra.sessionId`; also the per-session rate key. */
  sessionId: string;
  issuedAt: number;
  expiresAt: number;
};

export function mintPublicChatToken(input: {
  endpointId: string;
  endpointSlug: string;
  ttlSeconds: number;
}): { token: string; payload: PublicChatToken } {
  const now = Date.now();
  const payload: PublicChatToken = {
    endpointId: input.endpointId,
    endpointSlug: input.endpointSlug,
    sessionId: randomUUID(),
    issuedAt: now,
    expiresAt: now + input.ttlSeconds * 1000,
  };
  const token = encryptString(JSON.stringify(payload)).toString("base64url");
  return { token, payload };
}

/** Returns the payload, or `null` if malformed, tampered, or expired. */
export function verifyPublicChatToken(token: string): PublicChatToken | null {
  try {
    const p = JSON.parse(decryptString(Buffer.from(token, "base64url"))) as PublicChatToken;
    if (
      typeof p.expiresAt !== "number" ||
      typeof p.endpointId !== "string" ||
      typeof p.endpointSlug !== "string" ||
      typeof p.sessionId !== "string"
    ) {
      return null;
    }
    if (p.expiresAt < Date.now()) return null;
    return p;
  } catch {
    return null;
  }
}

/**
 * Argon2id primitives for both api_key bearers AND operator passwords:
 *
 * - `mintBearer()` returns a 32-byte URL-safe random token (the only time
 *   cleartext exists) plus an argon2id hash + 4-char preview for persistence.
 * - `verifyBearer(hash, candidate)` is constant-time via argon2 internals
 *   and is used to verify both api_key cleartext AND operator passwords.
 * - `hashPassword` / `verifyPassword` are thin aliases — same algorithm,
 *   same cost parameters — so we don't grow two crypto surfaces.
 *
 * Tokens / passwords are returned to the operator exactly once at creation.
 * Lost token = rotate; lost password = reset via `setUserPassword`. We
 * cannot recover plaintext from the hash.
 */
import { randomBytes } from "node:crypto";
import { hash, verify } from "@node-rs/argon2";

const ARGON2_OPTS = {
  // @node-rs/argon2 defaults to Argon2id; we omit `algorithm` here because
  // the `Algorithm` enum is a const enum and can't be referenced under
  // `isolatedModules: true`. Cost params below stay conservative — these
  // tokens are checked on every MCP tool call.
  memoryCost: 1 << 14, // 16 MiB
  timeCost: 2,
  outputLen: 32,
};

export type MintedBearer = {
  cleartext: string;
  hash: string;
  preview: string;
};

export async function mintBearer(): Promise<MintedBearer> {
  // 32 random bytes → ~43-char base64url string. No `=` padding, no `+/`,
  // safe to embed in URLs and headers.
  const cleartext = randomBytes(32).toString("base64url");
  const h = await hash(cleartext, ARGON2_OPTS);
  return { cleartext, hash: h, preview: cleartext.slice(-4) };
}

export function verifyBearer(storedHash: string, candidate: string): Promise<boolean> {
  return verify(storedHash, candidate);
}

export function hashPassword(plaintext: string): Promise<string> {
  return hash(plaintext, ARGON2_OPTS);
}

export function verifyPassword(storedHash: string, candidate: string): Promise<boolean> {
  return verify(storedHash, candidate);
}

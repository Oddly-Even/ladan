/**
 * Bearer-token issuance + verification for `Collection.mcpTokenHash`.
 *
 * - `mintBearer()` returns a 32-byte URL-safe random token (the only time
 *   cleartext exists) plus an argon2id hash + 4-char preview for persistence.
 * - `verifyBearer(hash, candidate)` is constant-time via argon2 internals.
 *
 * Tokens are returned to the operator exactly once at collection-creation
 * time. Lost token = re-issue (we cannot recover from the hash).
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

/**
 * AES-256-GCM wrap/unwrap for at-rest secrets (provider API keys, basic-auth
 * passwords on CrawlSources). Output layout: `nonce(12) || ciphertext || tag(16)`.
 *
 * Key is loaded from APP_ENCRYPTION_KEY (base64-encoded 32 raw bytes). Losing
 * the key = unrecoverable ciphertexts. See runbook in README.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { loadConfig } from "@/lib/config";

const NONCE_BYTES = 12;
const TAG_BYTES = 16;

let cachedKey: Buffer | null = null;
function key(): Buffer {
  if (cachedKey) return cachedKey;
  cachedKey = Buffer.from(loadConfig().APP_ENCRYPTION_KEY, "base64");
  if (cachedKey.length !== 32) {
    throw new Error("APP_ENCRYPTION_KEY must decode to exactly 32 bytes");
  }
  return cachedKey;
}

export function encryptString(plaintext: string): Buffer {
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv("aes-256-gcm", key(), nonce);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.concat([nonce, ciphertext, tag]);
}

export function decryptString(blob: Buffer): string {
  if (blob.length < NONCE_BYTES + TAG_BYTES) {
    throw new Error("ciphertext blob too short");
  }
  const nonce = blob.subarray(0, NONCE_BYTES);
  const tag = blob.subarray(blob.length - TAG_BYTES);
  const ciphertext = blob.subarray(NONCE_BYTES, blob.length - TAG_BYTES);
  const decipher = createDecipheriv("aes-256-gcm", key(), nonce);
  decipher.setAuthTag(tag);
  const out = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  return out.toString("utf8");
}

/**
 * Last 4 characters of the cleartext. Stored alongside the ciphertext so
 * operators can identify which key a row holds without revealing it.
 * Same shape as the common `credential_preview` pattern.
 */
export function preview(plaintext: string): string {
  return plaintext.slice(-4);
}

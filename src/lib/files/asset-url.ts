/**
 * Stable, signed URLs for document image assets (`file_asset`). The URL is
 * baked into `uploaded_file.extracted_markdown` (and copied into `chunk.text`),
 * then returned to external MCP hosts that GET it without an operator session —
 * so it must be non-guessable and valid for the life of the chunk.
 *
 * The signature is an HMAC-SHA256 over the asset id (plus an optional expiry),
 * keyed by a value DERIVED from `APP_ENCRYPTION_KEY` via HKDF — never the raw
 * encryption key directly, so a leaked URL-signing key can't be used to forge
 * at-rest secret ciphertexts and vice-versa.
 */
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { loadConfig } from "@/lib/config";

const HKDF_INFO = "ladan-file-asset-url-v1";
/** Path segment all asset URLs share — used by the markdown rewriter for idempotency. */
export const ASSET_URL_PATH = "/api/assets/";

/** Image extensions an asset URL may carry (purely a self-describing hint). */
const ASSET_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bin)$/i;

let cachedKey: Buffer | null = null;
function signingKey(): Buffer {
  if (cachedKey) return cachedKey;
  const raw = Buffer.from(loadConfig().APP_ENCRYPTION_KEY, "base64");
  if (raw.length !== 32) {
    throw new Error("APP_ENCRYPTION_KEY must decode to exactly 32 bytes");
  }
  // Empty salt is fine — HKDF with a high-entropy IKM and a fixed info label
  // yields a domain-separated subkey deterministically.
  cachedKey = Buffer.from(hkdfSync("sha256", raw, new Uint8Array(0), HKDF_INFO, 32));
  return cachedKey;
}

function computeSig(assetId: string, exp?: number): string {
  return createHmac("sha256", signingKey())
    .update(`${assetId}.${exp ?? ""}`)
    .digest("base64url");
}

/**
 * Build the absolute, signed URL for an asset. No expiry by default — the
 * chunk text and the asset row live and die together, so a long-lived
 * non-guessable signature is the right model. `exp` (epoch seconds) is kept
 * for future tightening; when set it is bound into the signature.
 *
 * `ext` (e.g. "png") makes the URL self-describing so consumers can infer the
 * image type from the path without fetching — it is NOT part of the signed
 * payload (cosmetic hint only; the serve route's `Content-Type` comes from the
 * stored row, and lookup is by id, so the extension can't be abused).
 */
export function signAssetUrl(assetId: string, opts: { exp?: number; ext?: string } = {}): string {
  const { exp, ext } = opts;
  const baseUrl = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  const sig = computeSig(assetId, exp);
  const extPart = ext ? `.${ext}` : "";
  const expPart = exp ? `&exp=${exp}` : "";
  return `${baseUrl}${ASSET_URL_PATH}${assetId}${extPart}?sig=${sig}${expPart}`;
}

/**
 * Recover the bare asset id from a route path param, stripping any
 * self-describing extension (`{uuid}.png` → `{uuid}`). Extensionless params
 * (URLs minted before self-describing extensions) pass through unchanged.
 */
export function assetIdFromPathParam(param: string): string {
  return param.replace(ASSET_EXT_RE, "");
}

/** Constant-time verification of a signature for an asset id (+ optional expiry). */
export function verifyAssetSig(assetId: string, sig: string, exp?: number): boolean {
  if (exp !== undefined && Number.isFinite(exp) && exp * 1000 < Date.now()) return false;
  const expected = Buffer.from(computeSig(assetId, exp), "utf8");
  const got = Buffer.from(sig, "utf8");
  if (expected.length !== got.length) return false;
  return timingSafeEqual(expected, got);
}

/** Whether a markdown image `src` already points at our asset route (idempotency guard). */
export function isAssetUrl(src: string): boolean {
  return src.includes(ASSET_URL_PATH);
}

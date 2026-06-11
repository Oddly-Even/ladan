/**
 * Advisory models-catalog lookup for the standby-provider picker. Before an
 * operator saves a standby credential, the dialog asks this module whether
 * the candidate provider lists the model — and under which wire id, since
 * vLLM-style hosts often prefix the same weights (`intfloat/…` vs the bare
 * name). The result is ADVISORY: for embeddings the same-weights cosine
 * probe (`embedding-probe.ts`) remains the authoritative save-time gate,
 * and gateway catalogs are frequently incomplete, so "not found" warns
 * rather than blocks.
 *
 * Like `ai-sdk-factory.ts`, the cleartext API key never leaves this module.
 */
import { decryptString } from "@/lib/crypto/encryption";
import { logger } from "@/lib/logger";
import { loadProviderCredential } from "./credentials";
import type { ProviderCredentialRow } from "./types";

const log = logger.child({ component: "provider-catalog" });

const CATALOG_TIMEOUT_MS = 8_000;
const OPENAI_DEFAULT_BASE_URL = "https://api.openai.com/v1";

export type CatalogMatch =
  | { kind: "exact" }
  | { kind: "variant"; candidates: string[] }
  | { kind: "not_found" };

/** Narrow fetch seam — the runtime `fetch` type drags in Bun's `preconnect`. */
export type FetchLike = (input: string | URL, init?: RequestInit) => Promise<Response>;

function basename(id: string): string {
  const idx = id.lastIndexOf("/");
  return (idx === -1 ? id : id.slice(idx + 1)).toLowerCase();
}

/**
 * Classify how `target` relates to a provider's catalog ids. Exact
 * (case-sensitive) match wins; otherwise ids that equal the target
 * case-insensitively or share its basename (the segment after the last
 * `/`, compared in both directions) are variant candidates — the same
 * model published under a different wire id. Candidates keep catalog
 * order; case-only differences are variants on purpose, because the
 * stored standby id must use the provider's casing.
 */
export function matchWireModelId(target: string, catalogIds: string[]): CatalogMatch {
  if (catalogIds.includes(target)) return { kind: "exact" };
  const targetLower = target.toLowerCase();
  const targetBase = basename(target);
  const candidates: string[] = [];
  for (const id of catalogIds) {
    if (candidates.includes(id)) continue;
    if (id.toLowerCase() === targetLower || basename(id) === targetBase) {
      candidates.push(id);
    }
  }
  return candidates.length > 0 ? { kind: "variant", candidates } : { kind: "not_found" };
}

/**
 * Fetch the wire model ids a credential's `GET /models` endpoint lists.
 * Returns null when the catalog is unreadable (no endpoint, auth failure,
 * timeout, malformed body) — callers treat that as "unknown", never as
 * "absent". `fetchImpl` is a test seam.
 */
export async function listProviderModelIds(
  cred: ProviderCredentialRow,
  fetchImpl: FetchLike = fetch,
): Promise<string[] | null> {
  const base = (cred.baseUrl ?? OPENAI_DEFAULT_BASE_URL).replace(/\/+$/, "");
  const apiKey = decryptString(cred.apiKeyEncrypted);
  try {
    const res = await fetchImpl(`${base}/models`, {
      headers: { authorization: `Bearer ${apiKey}` },
      signal: AbortSignal.timeout(CATALOG_TIMEOUT_MS),
    });
    if (!res.ok) {
      log.info({ credentialId: cred.id, status: res.status }, "models catalog returned non-OK");
      return null;
    }
    const body: unknown = await res.json();
    const data = (body as { data?: unknown })?.data;
    if (!Array.isArray(data)) return null;
    return data
      .map((item) => (item as { id?: unknown })?.id)
      .filter((id): id is string => typeof id === "string");
  } catch (err) {
    log.info(
      { credentialId: cred.id, err: err instanceof Error ? err.message : String(err) },
      "models catalog unreadable",
    );
    return null;
  }
}

export type CatalogCheckResult =
  | { status: "exact" }
  | { status: "variant"; candidates: string[] }
  | { status: "not_found" }
  /** Catalog endpoint unavailable or unparseable — nothing was verified. */
  | { status: "unknown" }
  /** Credential kind has no models catalog (anthropic). */
  | { status: "unsupported" };

/**
 * Check whether the standby candidate credential lists `modelName` in its
 * models catalog, classifying variant wire ids for the same model.
 */
export async function checkStandbyModelCatalog(
  standbyProviderCredentialId: string,
  modelName: string,
  fetchImpl?: FetchLike,
): Promise<CatalogCheckResult> {
  const cred = await loadProviderCredential(standbyProviderCredentialId);
  if (!cred) throw new Error(`provider_credential ${standbyProviderCredentialId} not found`);
  if (cred.kind === "anthropic") return { status: "unsupported" };

  const ids = await listProviderModelIds(cred, fetchImpl);
  if (ids === null) return { status: "unknown" };

  const match = matchWireModelId(modelName, ids);
  switch (match.kind) {
    case "exact":
      return { status: "exact" };
    case "variant":
      return { status: "variant", candidates: match.candidates };
    case "not_found":
      return { status: "not_found" };
  }
}

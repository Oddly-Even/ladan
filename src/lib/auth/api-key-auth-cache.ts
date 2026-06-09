/**
 * In-process TTL cache for the MCP bearer-auth hot path.
 *
 * Every MCP tool call re-resolves its bearer before any work starts: an
 * argon2id verify (deliberately expensive, tens of ms of CPU) plus the
 * grant's scope/policy row reads. This cache short-circuits both for
 * `AUTH_CACHE_TTL_MS` (default 60 s, `0` disables):
 *
 *  - **Bearer entries**: `sha256(cleartext)` → the resolved key. A plain
 *    sha256 (not argon2) is safe as the cache key — the token carries 256
 *    bits of entropy, the digest never leaves the process, and lookup is
 *    hash-equality so there is no timing channel on the cleartext.
 *  - **Grant entries**: `(apiKeyId, mcpServerId)` → access + the
 *    **un-narrowed** ceiling + policy + ABAC bindings. ABAC *narrowing* is
 *    deliberately NOT cached: it depends on per-request forwarded-identity
 *    headers and on collection `resource_tag` rows that mutate outside the
 *    api-key service functions. Caching the narrowed result would leave a
 *    *widened* grant cached after a tag edit.
 *
 * Positives only — failed verifies are never cached. Negative entries would
 * let a token-spraying client grow the maps unboundedly and would pin a
 * just-rotated key's 401 for the TTL. A hard size cap (drop-oldest)
 * backstops even the positive path.
 *
 * Invalidation: the api-key service functions (`rotateApiKey`,
 * `revokeApiKey`, `deleteApiKey`, `setApiKeyScope`, `setApiKeyBindings`)
 * call {@link invalidateApiKey} after their writes. Single-tenant: one
 * Next.js process serves the operator UI, REST, and MCP surfaces, so
 * in-process invalidation is complete; the BullMQ workers never resolve api
 * keys. Collection-deletion FK cascades can drop `api_key_collection` rows
 * without a bust — that staleness is in the *narrower* direction only (the
 * cache keeps the stricter pre-delete ceiling until the TTL), which is safe.
 * The TTL bounds any missed invalidation path to `AUTH_CACHE_TTL_MS`.
 */
import { createHash } from "node:crypto";
import { loadConfig } from "@/lib/config";
import type { ApiKeyMcpGrant, ResolvedApiKey } from "@/lib/auth/api-keys"; // type-only: erased at runtime, no import cycle

const MAX_ENTRIES = 1000;

/**
 * Client-side floor between `last_used_at` touches on the cache-hit path.
 * Below the server-side 1-minute debounce so `last_used_at` keeps advancing
 * even when AUTH_CACHE_TTL_MS is raised past it (the DB predicate turns the
 * extra UPDATEs into no-ops).
 */
const LAST_USED_TOUCH_MS = 30_000;

type BearerEntry = {
  value: ResolvedApiKey;
  expiresAt: number;
  lastTouchedAt: number;
};

type GrantEntry = {
  apiKeyId: string;
  value: ApiKeyMcpGrant;
  expiresAt: number;
};

const bearerCache = new Map<string, BearerEntry>();
const grantCache = new Map<string, GrantEntry>();

function ttlMs(): number {
  return loadConfig().AUTH_CACHE_TTL_MS;
}

/** sha256-hex of the bearer cleartext — the bearer-cache key. */
export function bearerCacheKey(cleartext: string): string {
  return createHash("sha256").update(cleartext, "utf8").digest("hex");
}

/**
 * Look up a verified bearer. `shouldTouchLastUsed` is true at most once per
 * {@link LAST_USED_TOUCH_MS} per entry so the caller can keep `last_used_at`
 * live without issuing a (DB-debounced but still round-trip) UPDATE on every
 * hit.
 */
export function getCachedBearer(
  cacheKey: string,
): { value: ResolvedApiKey; shouldTouchLastUsed: boolean } | null {
  const entry = bearerCache.get(cacheKey);
  if (!entry) return null;
  const now = Date.now();
  if (entry.expiresAt <= now) {
    bearerCache.delete(cacheKey);
    return null;
  }
  const shouldTouch = now - entry.lastTouchedAt >= LAST_USED_TOUCH_MS;
  if (shouldTouch) entry.lastTouchedAt = now;
  return { value: entry.value, shouldTouchLastUsed: shouldTouch };
}

export function putCachedBearer(cacheKey: string, value: ResolvedApiKey): void {
  const ttl = ttlMs();
  if (ttl <= 0) return;
  evictIfFull(bearerCache, cacheKey);
  bearerCache.set(cacheKey, {
    value,
    expiresAt: Date.now() + ttl,
    lastTouchedAt: Date.now(),
  });
}

export function getCachedGrant(apiKeyId: string, mcpServerId: string): ApiKeyMcpGrant | null {
  const entry = grantCache.get(grantKey(apiKeyId, mcpServerId));
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    grantCache.delete(grantKey(apiKeyId, mcpServerId));
    return null;
  }
  return entry.value;
}

export function putCachedGrant(apiKeyId: string, mcpServerId: string, value: ApiKeyMcpGrant): void {
  const ttl = ttlMs();
  if (ttl <= 0) return;
  const key = grantKey(apiKeyId, mcpServerId);
  evictIfFull(grantCache, key);
  grantCache.set(key, { apiKeyId, value, expiresAt: Date.now() + ttl });
}

/**
 * Drop every cached entry derived from the given key — bearer entries by
 * value-scan (the maps are small and capped), grant entries by key scan.
 * Called by the api-key service functions after rotate / revoke / delete /
 * scope / binding writes.
 */
export function invalidateApiKey(apiKeyId: string): void {
  for (const [k, entry] of bearerCache) {
    if (entry.value.apiKeyId === apiKeyId) bearerCache.delete(k);
  }
  for (const [k, entry] of grantCache) {
    if (entry.apiKeyId === apiKeyId) grantCache.delete(k);
  }
}

/**
 * Test seam — integration tests TRUNCATE `api_key` with raw SQL, bypassing
 * the service-function invalidation hooks; the shared per-file setup calls
 * this so a stale entry can't authenticate a key from a previous test.
 */
export function _resetApiKeyAuthCache(): void {
  bearerCache.clear();
  grantCache.clear();
}

function grantKey(apiKeyId: string, mcpServerId: string): string {
  return `${apiKeyId}:${mcpServerId}`;
}

/** Drop-oldest when at capacity (Map preserves insertion order). */
function evictIfFull(map: Map<string, unknown>, incomingKey: string): void {
  if (map.size < MAX_ENTRIES || map.has(incomingKey)) return;
  const oldest = map.keys().next();
  if (!oldest.done) map.delete(oldest.value);
}

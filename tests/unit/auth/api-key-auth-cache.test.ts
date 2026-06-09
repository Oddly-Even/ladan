/**
 * In-process bearer-auth cache (src/lib/auth/api-key-auth-cache.ts):
 * TTL expiry, invalidation by apiKeyId, the size cap, and the
 * lastUsedAt touch debounce. Integration coverage of the mutate→bust
 * contract lives in tests/integration/mcp-servers-api.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  _resetApiKeyAuthCache,
  bearerCacheKey,
  getCachedBearer,
  getCachedGrant,
  invalidateApiKey,
  putCachedBearer,
  putCachedGrant,
} from "@/lib/auth/api-key-auth-cache";
import type { ApiKeyMcpGrant, ResolvedApiKey } from "@/lib/auth/api-keys";

const KEY_A: ResolvedApiKey = { apiKeyId: "key-a", apiAccess: true, provisioning: false };
const KEY_B: ResolvedApiKey = { apiKeyId: "key-b", apiAccess: false, provisioning: false };

const GRANT: ApiKeyMcpGrant = {
  hasAccess: true,
  ceiling: { collectionIds: null, capabilities: null, toolExposure: "flat" },
  policy: {
    trustForwardedUser: false,
    forwardedHeaderProfile: null,
    requireUser: false,
    minAssurance: "none",
    allowEmails: null,
    allowDomains: null,
    denyEmails: null,
    allowedTenants: null,
    ipAllowCidrs: null,
  },
  bindings: [],
  unmappedUserAccess: "none",
};

beforeEach(() => {
  _resetApiKeyAuthCache();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  _resetApiKeyAuthCache();
});

describe("bearer cache", () => {
  it("round-trips a positive entry and expires it after the TTL", () => {
    const k = bearerCacheKey("token-a");
    putCachedBearer(k, KEY_A);
    expect(getCachedBearer(k)?.value).toEqual(KEY_A);

    // Default AUTH_CACHE_TTL_MS is 60s.
    vi.advanceTimersByTime(59_000);
    expect(getCachedBearer(k)?.value).toEqual(KEY_A);
    vi.advanceTimersByTime(2_000);
    expect(getCachedBearer(k)).toBeNull();
  });

  it("debounces shouldTouchLastUsed to once per 30s per entry", () => {
    const k = bearerCacheKey("token-a");
    putCachedBearer(k, KEY_A);
    // Fresh entry was just touched by the put.
    expect(getCachedBearer(k)?.shouldTouchLastUsed).toBe(false);
    vi.advanceTimersByTime(29_000);
    expect(getCachedBearer(k)?.shouldTouchLastUsed).toBe(false);
    vi.advanceTimersByTime(1_000);
    // 30s past the put: fire once, then re-arm.
    expect(getCachedBearer(k)?.shouldTouchLastUsed).toBe(true);
    expect(getCachedBearer(k)?.shouldTouchLastUsed).toBe(false);
    vi.advanceTimersByTime(29_999);
    expect(getCachedBearer(k)?.shouldTouchLastUsed).toBe(false);
  });

  it("distinct cleartexts get distinct keys", () => {
    expect(bearerCacheKey("a")).not.toBe(bearerCacheKey("b"));
    expect(bearerCacheKey("a")).toBe(bearerCacheKey("a"));
  });
});

describe("grant cache", () => {
  it("round-trips per (apiKeyId, mcpServerId) and expires after the TTL", () => {
    putCachedGrant("key-a", "srv-1", GRANT);
    expect(getCachedGrant("key-a", "srv-1")).toEqual(GRANT);
    expect(getCachedGrant("key-a", "srv-2")).toBeNull();
    expect(getCachedGrant("key-b", "srv-1")).toBeNull();

    vi.advanceTimersByTime(61_000);
    expect(getCachedGrant("key-a", "srv-1")).toBeNull();
  });
});

describe("invalidateApiKey", () => {
  it("drops bearer entries by value and grant entries by key, leaving others", () => {
    const ka = bearerCacheKey("token-a");
    const kb = bearerCacheKey("token-b");
    putCachedBearer(ka, KEY_A);
    putCachedBearer(kb, KEY_B);
    putCachedGrant("key-a", "srv-1", GRANT);
    putCachedGrant("key-a", "srv-2", GRANT);
    putCachedGrant("key-b", "srv-1", GRANT);

    invalidateApiKey("key-a");

    expect(getCachedBearer(ka)).toBeNull();
    expect(getCachedBearer(kb)?.value).toEqual(KEY_B);
    expect(getCachedGrant("key-a", "srv-1")).toBeNull();
    expect(getCachedGrant("key-a", "srv-2")).toBeNull();
    expect(getCachedGrant("key-b", "srv-1")).toEqual(GRANT);
  });
});

describe("size cap", () => {
  it("drops the oldest entry at capacity instead of growing unboundedly", () => {
    const first = bearerCacheKey("token-0");
    putCachedBearer(first, KEY_A);
    for (let i = 1; i <= 1000; i++) {
      putCachedBearer(bearerCacheKey(`token-${i}`), KEY_B);
    }
    // 1001 puts against a 1000-entry cap: the oldest fell out.
    expect(getCachedBearer(first)).toBeNull();
    expect(getCachedBearer(bearerCacheKey("token-1000"))?.value).toEqual(KEY_B);
  });
});

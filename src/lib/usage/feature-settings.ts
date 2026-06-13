/**
 * On/off switches for the optional, internal AI features — the operator-assist
 * helper, insights gap-mining, groundedness scoring, and the operator
 * playground. Backed by the `feature_setting` table (one row per feature; a
 * missing row means enabled). Lets an operator turn off a feature whose cost is
 * too high without touching env or config.
 *
 * `isFeatureEnabled` / `assertFeatureEnabled` are the runtime guards called at
 * each feature's entry point. A disabled feature should fail QUIETLY — callers
 * catch `FeatureDisabledError` and no-op (return their existing "not available"
 * shape) rather than 500 an end-user request.
 *
 * Reads go through a short-TTL in-process cache (mirrors `cost-caps.ts`); the
 * command that mutates a setting calls `invalidateFeatureSettingCache` so the
 * change takes effect immediately in-process.
 */
import { db } from "@/lib/db/client";
import { featureSetting } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import { FEATURE_KEYS, type FeatureKey } from "./features";

const log = logger.child({ component: "feature-settings" });

const CACHE_TTL_MS = 30_000;

export type FeatureSettingStatus = {
  feature: FeatureKey;
  enabled: boolean;
};

/** Thrown by `assertFeatureEnabled` when a feature is turned off. */
export class FeatureDisabledError extends Error {
  readonly feature: FeatureKey;
  constructor(feature: FeatureKey) {
    super(`Feature "${feature}" is disabled by the operator.`);
    this.name = "FeatureDisabledError";
    this.feature = feature;
  }
}

type SettingsCache = {
  loadedAt: number;
  /** Only features explicitly set to disabled; everything else is enabled. */
  disabled: Set<FeatureKey>;
};

let cache: SettingsCache | null = null;
let refreshPromise: Promise<SettingsCache> | null = null;

/** Whether a feature is on. Defaults to true; fail-open (true) on internal errors. */
export async function isFeatureEnabled(feature: FeatureKey): Promise<boolean> {
  try {
    const snapshot = await loadCache();
    return !snapshot.disabled.has(feature);
  } catch (err) {
    log.error(
      { err: err instanceof Error ? err.message : String(err), feature },
      "feature-setting check failed — treating feature as enabled (fail-open)",
    );
    return true;
  }
}

/** Throws {@link FeatureDisabledError} when the feature is off. */
export async function assertFeatureEnabled(feature: FeatureKey): Promise<void> {
  if (!(await isFeatureEnabled(feature))) throw new FeatureDisabledError(feature);
}

/** All features with their on/off state (defaults to enabled), for the /usage UI + MCP read. */
export async function listFeatureSettings(): Promise<FeatureSettingStatus[]> {
  const rows = await db.select().from(featureSetting);
  const byFeature = new Map(rows.map((r) => [r.feature as FeatureKey, r.enabled]));
  return FEATURE_KEYS.map((feature) => ({
    feature,
    enabled: byFeature.get(feature) ?? true,
  }));
}

/** Drop the cached view so a toggle takes effect immediately in-process. */
export function invalidateFeatureSettingCache(): void {
  cache = null;
}

async function loadCache(): Promise<SettingsCache> {
  if (cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) return cache;
  if (!refreshPromise) {
    refreshPromise = refresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

async function refresh(): Promise<SettingsCache> {
  const rows = await db.select().from(featureSetting);
  const disabled = new Set<FeatureKey>();
  for (const r of rows) {
    if (!r.enabled) disabled.add(r.feature as FeatureKey);
  }
  const next: SettingsCache = { loadedAt: Date.now(), disabled };
  cache = next;
  return next;
}

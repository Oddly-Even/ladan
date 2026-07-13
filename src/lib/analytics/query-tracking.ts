/**
 * The query-tracking opt-in — whether Ladan may log what people ask.
 *
 * `query_signal` rows (the log behind /insights and Morgonbriefen's question
 * facts) are only written when the operator has explicitly enabled tracking
 * (`instance_settings.query_tracking_enabled`). Privacy posture is opt-in and
 * FAIL-CLOSED: a missing row, NULL column, or read error all mean "off" — the
 * opposite default of `feature-settings.ts`, whose fail-open semantics fit
 * cost toggles but not data collection.
 *
 * Reads go through a short-TTL in-process cache (this sits on the hot path of
 * every knowledge-tool call, and unlike `loadInstanceSettingsRow`'s
 * invalidate-on-write cache the TTL also bounds staleness across replicas).
 * The mutating command calls `invalidateQueryTrackingCache` so a toggle takes
 * effect immediately in-process.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { instanceSettings } from "@/lib/db/schema";
import { logger } from "@/lib/logger";

const log = logger.child({ component: "query-tracking" });

const CACHE_TTL_MS = 30_000;

let cache: { loadedAt: number; enabled: boolean } | null = null;
let refreshPromise: Promise<boolean> | null = null;

/** Whether query tracking is on. Defaults to false; fail-closed on errors. */
export async function isQueryTrackingEnabled(): Promise<boolean> {
  if (cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) return cache.enabled;
  if (!refreshPromise) {
    refreshPromise = refresh().finally(() => {
      refreshPromise = null;
    });
  }
  return refreshPromise;
}

/** Drop the cached flag — call after a write so the next read reflects it. */
export function invalidateQueryTrackingCache(): void {
  cache = null;
}

async function refresh(): Promise<boolean> {
  let enabled = false;
  try {
    const [row] = await db
      .select({ enabled: instanceSettings.queryTrackingEnabled })
      .from(instanceSettings)
      .where(eq(instanceSettings.id, "singleton"))
      .limit(1);
    enabled = row?.enabled === true;
  } catch (err) {
    log.error(
      { err: err instanceof Error ? err.message : String(err) },
      "query-tracking check failed — treating tracking as off (fail-closed)",
    );
    enabled = false;
  }
  cache = { loadedAt: Date.now(), enabled };
  return enabled;
}

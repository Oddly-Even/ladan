/**
 * Per-service query stats — the numbers behind the service card footer and the
 * Kvalitet stat tiles: how much the service is asked (7-day window + prior
 * week for the trend) and how often a query found nothing ("utan källträff").
 *
 * Sourced from `query_signal` filtered on the service's channel grants, so the
 * service page agrees with /insights by construction: zero-hit uses the same
 * exclusion as `classifyWeakSignal` (a `redirected` result is a routing
 * correction, not a failed retrieval). Returns null when the query-tracking
 * opt-in is off — the UI shows an explicit "tracking is off" state instead of
 * a misleading 0.
 */
import { and, gte, inArray, sql } from "drizzle-orm";
import { isQueryTrackingEnabled } from "@/lib/analytics/query-tracking";
import { db } from "@/lib/db/client";
import { querySignal } from "@/lib/db/schema";

export type ServiceQueryStats = {
  /** Queries in the trailing 7 days. */
  total7d: number;
  /** Queries in the 7 days before that — the "+18 % mot föregående vecka" base. */
  prior7d: number;
  /** Trailing-7-day queries that found nothing (hit_count = 0, non-redirect). */
  zeroHit7d: number;
};

const WEEK_MS = 7 * 86_400_000;

/**
 * One batched rollup for a whole page of services. Grants are counted per
 * service (a revoked channel's history is still real traffic). Returns null
 * when query tracking is off (fail-closed, like the recorder).
 */
export async function loadServiceQueryStats(
  services: { serviceId: string; apiKeyIds: string[] }[],
): Promise<Map<string, ServiceQueryStats> | null> {
  if (!(await isQueryTrackingEnabled())) return null;

  const stats = new Map<string, ServiceQueryStats>(
    services.map((s) => [s.serviceId, { total7d: 0, prior7d: 0, zeroHit7d: 0 }]),
  );
  const allKeyIds = [...new Set(services.flatMap((s) => s.apiKeyIds))];
  if (allKeyIds.length === 0) return stats;

  const now = Date.now();
  const twoWeeksAgo = new Date(now - 2 * WEEK_MS);
  // Interpolated into raw SQL (no column driver mapping), so pass ISO text —
  // a bare Date param serializes as "Thu Jul 09 2026 …", which postgres
  // rejects for timestamptz comparisons.
  const weekAgoIso = new Date(now - WEEK_MS).toISOString();

  const rows = await db
    .select({
      apiKeyId: querySignal.apiKeyId,
      total7d: sql<number>`count(*) filter (where ${querySignal.ts} >= ${weekAgoIso})::int`,
      prior7d: sql<number>`count(*) filter (where ${querySignal.ts} < ${weekAgoIso})::int`,
      zeroHit7d: sql<number>`count(*) filter (where ${querySignal.ts} >= ${weekAgoIso} and ${querySignal.hitCount} = 0 and ${querySignal.result} <> 'redirected')::int`,
    })
    .from(querySignal)
    .where(and(inArray(querySignal.apiKeyId, allKeyIds), gte(querySignal.ts, twoWeeksAgo)))
    .groupBy(querySignal.apiKeyId);

  const byKey = new Map(rows.map((r) => [r.apiKeyId, r]));
  for (const service of services) {
    const entry = stats.get(service.serviceId)!;
    for (const keyId of service.apiKeyIds) {
      const row = byKey.get(keyId);
      if (!row) continue;
      entry.total7d += row.total7d;
      entry.prior7d += row.prior7d;
      entry.zeroHit7d += row.zeroHit7d;
    }
  }
  return stats;
}

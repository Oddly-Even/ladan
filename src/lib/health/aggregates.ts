/**
 * KPI rollups + per-collection "needs attention" counts for the in-app
 * crawl evaluation surface. Computed live against the existing tables;
 * no aggregation tables, no background materialization.
 *
 * Windows: "24h" and "7d". Phase 1 only ships "24h"; the 7d toggle is
 * built but the page renders a single window. Phase 2 adds the toggle UI.
 */
import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collectionSource, crawlRun, crawlRunPage, crawlSource, usageEvent } from "@/lib/db/schema";
import { computeSourceHealth, isAttentionKind } from "@/lib/health/source-health";

export type HealthWindow = "24h" | "7d";

export type HealthAggregates = {
  window: HealthWindow;
  pagesIndexedPerHour: number;
  runSuccessRate: number;
  cacheHitRatio: number;
  meanRunDurationMs: number | null;
  p95RunDurationMs: number | null;
  meanLagMinutes: number | null;
  embedCostTotal: number;
  embedCostCurrency: string | null;
  topFailingSources: TopFailingSource[];
  runsCompleted: number;
  runsPartial: number;
  runsFailed: number;
};

export type TopFailingSource = {
  crawlSourceId: string;
  url: string;
  totalRuns: number;
  failedRuns: number;
  failureRate: number;
};

function windowHours(window: HealthWindow): number {
  return window === "24h" ? 24 : 24 * 7;
}

function windowStart(window: HealthWindow): Date {
  return new Date(Date.now() - windowHours(window) * 60 * 60_000);
}

export async function loadHealthAggregates(window: HealthWindow): Promise<HealthAggregates> {
  const since = windowStart(window);
  const hours = windowHours(window);

  // Run status counts within window
  const [statusRow] = await db
    .select({
      completed: sql<number>`COUNT(*) FILTER (WHERE ${crawlRun.status} = 'completed' AND ${crawlRun.terminationReason} = 'ok')::int`,
      partial: sql<number>`COUNT(*) FILTER (WHERE ${crawlRun.status} = 'completed' AND ${crawlRun.terminationReason} IS DISTINCT FROM 'ok')::int`,
      failed: sql<number>`COUNT(*) FILTER (WHERE ${crawlRun.status} = 'failed')::int`,
    })
    .from(crawlRun)
    .where(
      and(
        gte(crawlRun.createdAt, since),
        inArray(crawlRun.status, ["completed", "failed", "cancelled"]),
      ),
    );
  const runsCompleted = statusRow?.completed ?? 0;
  const runsPartial = statusRow?.partial ?? 0;
  const runsFailed = statusRow?.failed ?? 0;
  const runsTerminal = runsCompleted + runsPartial + runsFailed;
  const runSuccessRate = runsTerminal === 0 ? 0 : runsCompleted / runsTerminal;

  // Per-page outcome counts within window (join through crawl_run so the
  // window applies to the parent run's createdAt, not the per-page row).
  const [pageRow] = await db
    .select({
      indexed: sql<number>`COUNT(*) FILTER (WHERE ${crawlRunPage.status} = 'indexed')::int`,
      unchanged: sql<number>`COUNT(*) FILTER (WHERE ${crawlRunPage.status} = 'unchanged')::int`,
    })
    .from(crawlRunPage)
    .innerJoin(crawlRun, eq(crawlRun.id, crawlRunPage.crawlRunId))
    .where(gte(crawlRun.createdAt, since));
  const indexedCount = pageRow?.indexed ?? 0;
  const unchangedCount = pageRow?.unchanged ?? 0;
  const fetchedCount = indexedCount + unchangedCount;
  const cacheHitRatio = fetchedCount === 0 ? 0 : unchangedCount / fetchedCount;
  const pagesIndexedPerHour = indexedCount / hours;

  // Run duration distribution. Postgres `percentile_cont` over ms diff.
  const [durationRow] = await db
    .select({
      mean: sql<
        number | null
      >`AVG(EXTRACT(EPOCH FROM (${crawlRun.finishedAt} - ${crawlRun.startedAt})) * 1000)::float8`,
      p95: sql<
        number | null
      >`PERCENTILE_CONT(0.95) WITHIN GROUP (ORDER BY EXTRACT(EPOCH FROM (${crawlRun.finishedAt} - ${crawlRun.startedAt})) * 1000)::float8`,
    })
    .from(crawlRun)
    .where(
      and(
        gte(crawlRun.createdAt, since),
        eq(crawlRun.status, "completed"),
        sql`${crawlRun.startedAt} IS NOT NULL AND ${crawlRun.finishedAt} IS NOT NULL`,
      ),
    );

  // Mean lag across all sources: now - last_successful_finished_at.
  // Sources that have never had a successful run are excluded from the
  // average (otherwise meanLag would explode for fresh deployments).
  const [lagRow] = await db
    .select({
      avgMinutes: sql<
        number | null
      >`AVG(EXTRACT(EPOCH FROM (NOW() - last_ok.finished_at)) / 60)::float8`,
    })
    .from(
      sql`(
        SELECT DISTINCT ON (cr.crawl_source_id) cr.crawl_source_id, cr.finished_at
        FROM ${crawlRun} cr
        WHERE cr.status = 'completed'
          AND cr.termination_reason = 'ok'
          AND cr.finished_at IS NOT NULL
        ORDER BY cr.crawl_source_id, cr.finished_at DESC
      ) AS last_ok`,
    );

  // Embed cost — denormalized currency at insert time. We surface the
  // dominant currency and the sum within it; a multi-currency tenant is
  // edge-case in single-tenant deployments.
  const costRows = await db
    .select({
      currency: usageEvent.costCurrency,
      total: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
    })
    .from(usageEvent)
    .where(
      and(
        gte(usageEvent.ts, since),
        eq(usageEvent.callPhase, "crawl-embed"),
        sql`${usageEvent.costCurrency} IS NOT NULL`,
      ),
    )
    .groupBy(usageEvent.costCurrency)
    .orderBy(desc(sql<number>`SUM(${usageEvent.costTotal})`));
  const dominantCost = costRows[0] ?? null;

  // Top failing sources. Excludes sources with fewer than 3 runs in window
  // (a single failure shouldn't sink the leaderboard).
  const topFailingSources = await db
    .select({
      crawlSourceId: crawlRun.crawlSourceId,
      url: crawlSource.url,
      totalRuns: sql<number>`COUNT(*)::int`,
      failedRuns: sql<number>`COUNT(*) FILTER (WHERE ${crawlRun.status} = 'failed' OR ${crawlRun.terminationReason} IS DISTINCT FROM 'ok')::int`,
    })
    .from(crawlRun)
    .innerJoin(crawlSource, eq(crawlSource.id, crawlRun.crawlSourceId))
    .where(
      and(
        gte(crawlRun.createdAt, since),
        inArray(crawlRun.status, ["completed", "failed", "cancelled"]),
      ),
    )
    .groupBy(crawlRun.crawlSourceId, crawlSource.url)
    .having(
      sql`COUNT(*) >= 3 AND COUNT(*) FILTER (WHERE ${crawlRun.status} = 'failed' OR ${crawlRun.terminationReason} IS DISTINCT FROM 'ok') > 0`,
    )
    .orderBy(
      desc(
        sql<number>`COUNT(*) FILTER (WHERE ${crawlRun.status} = 'failed' OR ${crawlRun.terminationReason} IS DISTINCT FROM 'ok')::float / COUNT(*)`,
      ),
    )
    .limit(10);

  return {
    window,
    pagesIndexedPerHour,
    runSuccessRate,
    cacheHitRatio,
    meanRunDurationMs: durationRow?.mean ?? null,
    p95RunDurationMs: durationRow?.p95 ?? null,
    meanLagMinutes: lagRow?.avgMinutes ?? null,
    embedCostTotal: dominantCost?.total ?? 0,
    embedCostCurrency: dominantCost?.currency ?? null,
    topFailingSources: topFailingSources.map((r) => ({
      ...r,
      failureRate: r.totalRuns === 0 ? 0 : r.failedRuns / r.totalRuns,
    })),
    runsCompleted,
    runsPartial,
    runsFailed,
  };
}

export type CollectionHealthSummary = { needAttention: number; total: number };

/**
 * For a single collection, count how many of its sources currently flag
 * partial/overdue/stuck. Used by the CollectionCard badge. Internally
 * delegates to the batched helper so a row of N cards costs three queries
 * total instead of 3N.
 */
export async function collectionHealthSummary(
  collectionId: string,
): Promise<CollectionHealthSummary> {
  const map = await collectionHealthSummaries([collectionId]);
  return map.get(collectionId) ?? { needAttention: 0, total: 0 };
}

/**
 * Batched: hand in N collection ids, get a map back in three queries — one
 * to enumerate the (collection, source) pairs, one for terminal runs, one
 * for in-flight runs. Used by the home page so the card grid renders in
 * O(1) round-trips regardless of collection count.
 */
export async function collectionHealthSummaries(
  collectionIds: string[],
): Promise<Map<string, CollectionHealthSummary>> {
  const result = new Map<string, CollectionHealthSummary>();
  for (const id of collectionIds) result.set(id, { needAttention: 0, total: 0 });
  if (collectionIds.length === 0) return result;

  const links = await db
    .select({
      collectionId: collectionSource.collectionId,
      sourceId: crawlSource.id,
      refreshIntervalMinutes: crawlSource.refreshIntervalMinutes,
      nextRefreshAt: crawlSource.nextRefreshAt,
      autoRefresh: crawlSource.autoRefresh,
      paused: crawlSource.paused,
    })
    .from(collectionSource)
    .innerJoin(crawlSource, eq(crawlSource.id, collectionSource.crawlSourceId))
    .where(inArray(collectionSource.collectionId, collectionIds));

  if (links.length === 0) return result;

  const sources = links.map((l) => ({
    id: l.sourceId,
    refreshIntervalMinutes: l.refreshIntervalMinutes,
    nextRefreshAt: l.nextRefreshAt,
  }));
  const ids = Array.from(new Set(sources.map((s) => s.id)));

  // Most-recent terminal run per source.
  const terminalRows = await db
    .select({
      crawlSourceId: crawlRun.crawlSourceId,
      id: crawlRun.id,
      status: crawlRun.status,
      terminationReason: crawlRun.terminationReason,
      startedAt: crawlRun.startedAt,
      finishedAt: crawlRun.finishedAt,
      error: crawlRun.error,
      createdAt: crawlRun.createdAt,
      pagesCount: crawlRun.pagesCount,
      pagesToCrawl: crawlRun.pagesToCrawl,
      filesEnqueued: crawlRun.filesEnqueued,
      filesNew: crawlRun.filesNew,
      filesUpdated: crawlRun.filesUpdated,
      filesUnchanged: crawlRun.filesUnchanged,
      skippedByContentType: crawlRun.skippedByContentType,
      skippedByRobots: crawlRun.skippedByRobots,
      datasetsEnqueued: crawlRun.datasetsEnqueued,
      datasetsSkipped: crawlRun.datasetsSkipped,
    })
    .from(crawlRun)
    .where(
      and(
        inArray(crawlRun.crawlSourceId, ids),
        inArray(crawlRun.status, ["completed", "failed", "cancelled"]),
      ),
    )
    .orderBy(crawlRun.crawlSourceId, desc(crawlRun.createdAt));
  const lastTerminalBySource = new Map<string, (typeof terminalRows)[number]>();
  for (const row of terminalRows) {
    if (!lastTerminalBySource.has(row.crawlSourceId)) {
      lastTerminalBySource.set(row.crawlSourceId, row);
    }
  }

  // Any in-flight (queued|running) run per source.
  const inflightRows = await db
    .select()
    .from(crawlRun)
    .where(
      and(inArray(crawlRun.crawlSourceId, ids), inArray(crawlRun.status, ["queued", "running"])),
    );
  const inflightBySource = new Map<string, (typeof inflightRows)[number]>();
  for (const row of inflightRows) {
    inflightBySource.set(row.crawlSourceId, row);
  }

  for (const link of links) {
    const last = lastTerminalBySource.get(link.sourceId) ?? null;
    const running = inflightBySource.get(link.sourceId) ?? null;
    const lastFull = last
      ? {
          id: last.id,
          crawlSourceId: link.sourceId,
          status: last.status,
          pagesCount: last.pagesCount,
          pagesToCrawl: last.pagesToCrawl ?? null,
          filesEnqueued: last.filesEnqueued ?? 0,
          filesNew: last.filesNew ?? 0,
          filesUpdated: last.filesUpdated ?? 0,
          filesUnchanged: last.filesUnchanged ?? 0,
          skippedByContentType: last.skippedByContentType ?? 0,
          skippedByRobots: last.skippedByRobots ?? 0,
          datasetsEnqueued: last.datasetsEnqueued ?? 0,
          datasetsSkipped: last.datasetsSkipped ?? 0,
          startedAt: last.startedAt,
          finishedAt: last.finishedAt,
          terminationReason: last.terminationReason,
          error: last.error,
          createdAt: last.createdAt,
        }
      : null;
    const health = computeSourceHealth({
      source: {
        refreshIntervalMinutes: link.refreshIntervalMinutes,
        nextRefreshAt: link.nextRefreshAt,
        autoRefresh: link.autoRefresh,
        paused: link.paused,
      },
      lastRun: lastFull,
      runningRun: running,
      p95DurationMs: null,
    });
    const bucket = result.get(link.collectionId);
    if (!bucket) continue;
    bucket.total += 1;
    if (isAttentionKind(health.kind)) bucket.needAttention += 1;
  }

  return result;
}

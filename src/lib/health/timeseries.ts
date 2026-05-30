import { and, eq, gte, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { crawlRun, crawlRunPage, queueMetricSnapshot, usageEvent } from "@/lib/db/schema";
import type { HealthWindow } from "./aggregates";

function windowStart(window: HealthWindow): Date {
  const hours = window === "24h" ? 24 : 24 * 7;
  return new Date(Date.now() - hours * 60 * 60_000);
}

// ---------------------------------------------------------------------------
// Throughput: runs per hour bucketed by status
// ---------------------------------------------------------------------------

export type ThroughputPoint = {
  hour: string;
  completed: number;
  partial: number;
  failed: number;
};

export async function loadThroughputSeries(window: HealthWindow): Promise<ThroughputPoint[]> {
  const since = windowStart(window);
  const rows = await db
    .select({
      hour: sql<string>`date_trunc('hour', ${crawlRun.createdAt})::text`,
      completed: sql<number>`COUNT(*) FILTER (WHERE ${crawlRun.status} = 'completed' AND ${crawlRun.terminationReason} = 'ok')::int`,
      partial: sql<number>`COUNT(*) FILTER (WHERE ${crawlRun.status} = 'completed' AND ${crawlRun.terminationReason} IS DISTINCT FROM 'ok')::int`,
      failed: sql<number>`COUNT(*) FILTER (WHERE ${crawlRun.status} = 'failed')::int`,
    })
    .from(crawlRun)
    .where(gte(crawlRun.createdAt, since))
    .groupBy(sql`date_trunc('hour', ${crawlRun.createdAt})`)
    .orderBy(sql`date_trunc('hour', ${crawlRun.createdAt})`);

  return rows;
}

// ---------------------------------------------------------------------------
// Duration: mean + p95 per hour for completed runs
// ---------------------------------------------------------------------------

export type DurationPoint = {
  hour: string;
  meanMs: number | null;
  p95Ms: number | null;
};

export async function loadDurationSeries(window: HealthWindow): Promise<DurationPoint[]> {
  const since = windowStart(window);
  const rows = await db
    .select({
      hour: sql<string>`date_trunc('hour', ${crawlRun.createdAt})::text`,
      meanMs: sql<
        number | null
      >`AVG(EXTRACT(EPOCH FROM (${crawlRun.finishedAt} - ${crawlRun.startedAt})) * 1000)::float8`,
      p95Ms: sql<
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
    )
    .groupBy(sql`date_trunc('hour', ${crawlRun.createdAt})`)
    .orderBy(sql`date_trunc('hour', ${crawlRun.createdAt})`);

  return rows;
}

// ---------------------------------------------------------------------------
// Queue depth & utilization from snapshots
// ---------------------------------------------------------------------------

export type QueueDepthPoint = {
  hour: string;
  queueName: string;
  avgActive: number;
  avgWaiting: number;
  maxActive: number;
  avgUtilization: number;
};

export async function loadQueueDepthSeries(window: HealthWindow): Promise<QueueDepthPoint[]> {
  const since = windowStart(window);
  const rows = await db
    .select({
      hour: sql<string>`date_trunc('hour', ${queueMetricSnapshot.ts})::text`,
      queueName: queueMetricSnapshot.queueName,
      avgActive: sql<number>`AVG(${queueMetricSnapshot.activeCount})::float8`,
      avgWaiting: sql<number>`AVG(${queueMetricSnapshot.waitingCount})::float8`,
      maxActive: sql<number>`MAX(${queueMetricSnapshot.activeCount})::int`,
      avgUtilization: sql<number>`CASE WHEN MAX(${queueMetricSnapshot.maxConcurrency}) = 0 THEN 0 ELSE AVG(${queueMetricSnapshot.activeCount}::float / ${queueMetricSnapshot.maxConcurrency})::float8 END`,
    })
    .from(queueMetricSnapshot)
    .where(gte(queueMetricSnapshot.ts, since))
    .groupBy(sql`date_trunc('hour', ${queueMetricSnapshot.ts})`, queueMetricSnapshot.queueName)
    .orderBy(sql`date_trunc('hour', ${queueMetricSnapshot.ts})`);

  return rows;
}

// ---------------------------------------------------------------------------
// Embed cost per hour
// ---------------------------------------------------------------------------

export type EmbedCostPoint = {
  hour: string;
  cost: number;
  currency: string | null;
};

export async function loadEmbedCostSeries(window: HealthWindow): Promise<EmbedCostPoint[]> {
  const since = windowStart(window);
  const rows = await db
    .select({
      hour: sql<string>`date_trunc('hour', ${usageEvent.ts})::text`,
      cost: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
      currency: sql<string | null>`MODE() WITHIN GROUP (ORDER BY ${usageEvent.costCurrency})`,
    })
    .from(usageEvent)
    .where(
      and(
        gte(usageEvent.ts, since),
        eq(usageEvent.callPhase, "crawl-embed"),
        sql`${usageEvent.costCurrency} IS NOT NULL`,
      ),
    )
    .groupBy(sql`date_trunc('hour', ${usageEvent.ts})`)
    .orderBy(sql`date_trunc('hour', ${usageEvent.ts})`);

  return rows;
}

// ---------------------------------------------------------------------------
// Pages indexed per hour
// ---------------------------------------------------------------------------

export type PagesIndexedPoint = {
  hour: string;
  pages: number;
};

export async function loadPagesIndexedSeries(window: HealthWindow): Promise<PagesIndexedPoint[]> {
  const since = windowStart(window);
  const rows = await db
    .select({
      hour: sql<string>`date_trunc('hour', ${crawlRunPage.recordedAt})::text`,
      pages: sql<number>`COUNT(*) FILTER (WHERE ${crawlRunPage.status} = 'indexed')::int`,
    })
    .from(crawlRunPage)
    .where(gte(crawlRunPage.recordedAt, since))
    .groupBy(sql`date_trunc('hour', ${crawlRunPage.recordedAt})`)
    .orderBy(sql`date_trunc('hour', ${crawlRunPage.recordedAt})`);

  return rows;
}

// ---------------------------------------------------------------------------
// Bundle: all series in one call
// ---------------------------------------------------------------------------

export type TimeseriesBundle = {
  throughput: ThroughputPoint[];
  duration: DurationPoint[];
  queueDepth: QueueDepthPoint[];
  embedCost: EmbedCostPoint[];
};

export async function loadTimeseriesBundle(window: HealthWindow): Promise<TimeseriesBundle> {
  const [throughput, duration, queueDepth, embedCost] = await Promise.all([
    loadThroughputSeries(window),
    loadDurationSeries(window),
    loadQueueDepthSeries(window),
    loadEmbedCostSeries(window),
  ]);
  return { throughput, duration, queueDepth, embedCost };
}

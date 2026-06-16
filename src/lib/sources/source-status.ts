/**
 * Per-source trust/freshness status for the /open-data source panel. Distils
 * the richer `SourceHealth` classifier and the live run state into the four
 * operator-facing buckets the panel renders, and batches the document-count /
 * last-indexed lookups so a panel listing N sources is still two queries, not
 * 2N.
 *
 *   indexed   → green   "Indexerad"          (fresh, healthy)
 *   indexing  → neutral "Indexerar… N%"      (a crawl run is in flight)
 *   attention → amber   "Inaktuell · N dgr"  (stale by age, or health flagged it)
 *   paused    → neutral "Pausad"
 *   never-run → neutral "Aldrig indexerad"
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { crawlRun, dataSource, sourceDocument } from "@/lib/db/schema";
import {
  computeSourceHealth,
  isAttentionKind,
  type SourceHealthKind,
} from "@/lib/health/source-health";
import { runPageCountsForRuns, type RunPageCounts } from "@/lib/sources/crawl-runs";
import type { CrawlRunRow } from "@/lib/providers/types";

export type SourceStatusKind = "indexed" | "indexing" | "attention" | "paused" | "never-run";

export type SourceStatus = {
  kind: SourceStatusKind;
  /** Whole days since last index — drives the "· N dgr" suffix on `attention`. */
  staleDays: number | null;
  /** 0–100 crawl progress for `indexing`; null when the run extent is unknown. */
  progressPercent: number | null;
};

export type SourceStatusFields = {
  documentCount: number;
  lastIndexedAt: string | null;
  status: SourceStatus;
};

/**
 * A source reads as "attention" once its content is older than this, even when
 * the health classifier is content with it — manual sources never go `overdue`
 * (they have no cadence) but the operator still wants to know the data is aging.
 */
const STALE_AFTER_DAYS = 14;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function daysSince(iso: string | null, now: number): number | null {
  if (!iso) return null;
  return Math.max(0, Math.floor((now - new Date(iso).getTime()) / MS_PER_DAY));
}

/** Processed pages over the run's known extent → a 0–100 percent, or null. */
function runProgressPercent(run: CrawlRunRow, counts: RunPageCounts | undefined): number | null {
  const extent = run.pagesToCrawl ?? null;
  if (!extent || extent <= 0 || !counts) return null;
  const processed =
    counts.indexed +
    counts.unchanged +
    counts.http_error +
    counts.timeout +
    counts.fetch_error +
    counts.indexing_error +
    counts.skipped_robots +
    counts.skipped_unavailable;
  return Math.min(100, Math.max(0, Math.round((processed / extent) * 100)));
}

function deriveStatus(input: {
  healthKind: SourceHealthKind;
  paused: boolean;
  running: CrawlRunRow | null;
  runningPageCounts: RunPageCounts | undefined;
  lastIndexedAt: string | null;
  now: number;
}): SourceStatus {
  const { healthKind, paused, running, lastIndexedAt, now } = input;
  const staleDays = daysSince(lastIndexedAt, now);

  // A run in flight is the freshest signal — it wins over paused/stale.
  if (running) {
    return {
      kind: "indexing",
      staleDays,
      progressPercent: runProgressPercent(running, input.runningPageCounts),
    };
  }
  if (paused) return { kind: "paused", staleDays, progressPercent: null };
  if (!lastIndexedAt) return { kind: "never-run", staleDays: null, progressPercent: null };
  if (isAttentionKind(healthKind) || (staleDays !== null && staleDays > STALE_AFTER_DAYS)) {
    return { kind: "attention", staleDays, progressPercent: null };
  }
  return { kind: "indexed", staleDays, progressPercent: null };
}

type CrawlStatusInput = {
  id: string;
  refreshIntervalMinutes: number;
  nextRefreshAt: Date;
  autoRefresh: boolean;
  paused: boolean;
};

/**
 * Status for a set of crawl sources in two batched queries (document
 * aggregates + crawl runs) plus one for the in-flight runs' page counts.
 * Mirrors the per-source health computation the /crawls index does, scoped to
 * just the sources the caller asks about.
 */
export async function loadCrawlSourceStatuses(
  rows: CrawlStatusInput[],
  now: number = Date.now(),
): Promise<Map<string, SourceStatusFields>> {
  const out = new Map<string, SourceStatusFields>();
  const ids = rows.map((r) => r.id);
  if (ids.length === 0) return out;

  const [docRows, terminal, inflight] = await Promise.all([
    db
      .select({
        crawlSourceId: dataSource.crawlSourceId,
        documentCount: sql<number>`count(${sourceDocument.id}) filter (where ${sourceDocument.status} = 'ready')`,
        lastIndexedAt: sql<string | null>`max(${sourceDocument.indexedAt})`,
      })
      .from(dataSource)
      .leftJoin(sourceDocument, eq(sourceDocument.dataSourceId, dataSource.id))
      .where(inArray(dataSource.crawlSourceId, ids))
      .groupBy(dataSource.crawlSourceId),
    db
      .select()
      .from(crawlRun)
      .where(
        and(
          inArray(crawlRun.crawlSourceId, ids),
          inArray(crawlRun.status, ["completed", "failed", "cancelled"]),
        ),
      )
      .orderBy(crawlRun.crawlSourceId, desc(crawlRun.createdAt)),
    db
      .select()
      .from(crawlRun)
      .where(
        and(inArray(crawlRun.crawlSourceId, ids), inArray(crawlRun.status, ["queued", "running"])),
      ),
  ]);

  const docBySource = new Map<string, { documentCount: number; lastIndexedAt: string | null }>();
  for (const r of docRows) {
    if (r.crawlSourceId) {
      docBySource.set(r.crawlSourceId, {
        documentCount: Number(r.documentCount),
        lastIndexedAt: r.lastIndexedAt,
      });
    }
  }
  const lastBySource = new Map<string, CrawlRunRow>();
  for (const row of terminal) {
    if (!lastBySource.has(row.crawlSourceId)) lastBySource.set(row.crawlSourceId, row);
  }
  const inflightBySource = new Map<string, CrawlRunRow>();
  for (const row of inflight) inflightBySource.set(row.crawlSourceId, row);

  const runningPageCounts = await runPageCountsForRuns(
    inflight.filter((r) => r.status === "running").map((r) => r.id),
  );

  for (const source of rows) {
    const docs = docBySource.get(source.id) ?? null;
    const lastIndexedAt = docs?.lastIndexedAt ?? null;
    const running = inflightBySource.get(source.id) ?? null;
    const health = computeSourceHealth({
      source: {
        refreshIntervalMinutes: source.refreshIntervalMinutes,
        nextRefreshAt: source.nextRefreshAt,
        autoRefresh: source.autoRefresh,
        paused: source.paused,
      },
      lastRun: lastBySource.get(source.id) ?? null,
      runningRun: running,
      p95DurationMs: null,
      now,
    });
    out.set(source.id, {
      documentCount: docs?.documentCount ?? 0,
      lastIndexedAt,
      status: deriveStatus({
        healthKind: health.kind,
        paused: source.paused,
        running,
        runningPageCounts: running ? runningPageCounts.get(running.id) : undefined,
        lastIndexedAt,
        now,
      }),
    });
  }
  return out;
}

/** Most-recent `indexed_at` per data source, batched. */
export async function loadDataSourceLastIndexed(
  ids: string[],
): Promise<Map<string, string | null>> {
  const out = new Map<string, string | null>();
  if (ids.length === 0) return out;
  const rows = await db
    .select({
      dataSourceId: sourceDocument.dataSourceId,
      lastIndexedAt: sql<string | null>`max(${sourceDocument.indexedAt})`,
    })
    .from(sourceDocument)
    .where(inArray(sourceDocument.dataSourceId, ids))
    .groupBy(sourceDocument.dataSourceId);
  for (const r of rows) out.set(r.dataSourceId, r.lastIndexedAt);
  return out;
}

/**
 * Status for a dataset source. Datasets pull on the file-ingest worker (no
 * `crawl_run`), so there is no live "indexing" signal — they read as `indexed`
 * until their content ages past the staleness ceiling, then `attention`.
 */
export function deriveDatasetStatus(input: {
  paused: boolean;
  lastIndexedAt: string | null;
  now?: number;
}): SourceStatus {
  const now = input.now ?? Date.now();
  const staleDays = daysSince(input.lastIndexedAt, now);
  if (input.paused) return { kind: "paused", staleDays, progressPercent: null };
  if (!input.lastIndexedAt) return { kind: "never-run", staleDays: null, progressPercent: null };
  if (staleDays !== null && staleDays > STALE_AFTER_DAYS) {
    return { kind: "attention", staleDays, progressPercent: null };
  }
  return { kind: "indexed", staleDays, progressPercent: null };
}

/**
 * Service layer for crawl_run. `enqueueRun` is the only place that creates
 * a `queued` row — the worker handler transitions it through `running` →
 * `completed | failed`.
 */
import { and, desc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { crawlRun, crawlRunPage, usageEvent } from "@/lib/db/schema";
import { crawlQueue, enqueueRunOnce } from "@/lib/queue/queues";
import { requestCancel } from "@/lib/queue/cancel";
import type { CrawlRunRow } from "@/lib/providers/types";
import { logger } from "@/lib/logger";

const log = logger.child({ component: "crawl-runs" });

export type CrawlRunPageRow = typeof crawlRunPage.$inferSelect;
export type CrawlRunPageStatus = CrawlRunPageRow["status"];

export type RunPageCounts = Record<CrawlRunPageStatus, number> & { newPages: number };

function emptyCounts(): RunPageCounts {
  return {
    indexed: 0,
    unchanged: 0,
    http_error: 0,
    timeout: 0,
    fetch_error: 0,
    indexing_error: 0,
    skipped_robots: 0,
    skipped_unavailable: 0,
    newPages: 0,
  };
}

export async function enqueueRun(
  crawlSourceId: string,
  opts: { force?: boolean } = {},
): Promise<CrawlRunRow | null> {
  let row: CrawlRunRow | undefined;
  try {
    [row] = await db
      .insert(crawlRun)
      .values({
        crawlSourceId,
        status: "queued",
        pagesCount: 0,
      })
      .returning();
  } catch (err) {
    if (isActiveRunUniqueViolation(err)) return null;
    throw err;
  }

  if (!row) throw new Error("insert returned no row");
  await enqueueRunOnce(crawlSourceId, row.id, { force: opts.force });
  return row;
}

function isActiveRunUniqueViolation(err: unknown): boolean {
  const cause = err instanceof Error ? (err as Error & { cause?: unknown }).cause : err;
  const candidates = [err, cause] as unknown[];
  return candidates.some((candidate) => {
    if (!candidate || typeof candidate !== "object") return false;
    const obj = candidate as { code?: string; constraint?: string; constraint_name?: string };
    const constraint = obj.constraint ?? obj.constraint_name;
    return obj.code === "23505" && constraint === "crawl_run_one_active_per_source";
  });
}

export async function enqueueRunOrThrow(
  crawlSourceId: string,
  opts: { force?: boolean } = {},
): Promise<CrawlRunRow> {
  const run = await enqueueRun(crawlSourceId, opts);
  if (!run) throw new Error("A run is already queued or in progress for this source");
  return run;
}

export async function listRunsForSource(crawlSourceId: string): Promise<CrawlRunRow[]> {
  return db
    .select()
    .from(crawlRun)
    .where(eq(crawlRun.crawlSourceId, crawlSourceId))
    .orderBy(desc(crawlRun.createdAt))
    .limit(100);
}

export async function loadRun(runId: string): Promise<CrawlRunRow | null> {
  const [row] = await db.select().from(crawlRun).where(eq(crawlRun.id, runId)).limit(1);
  return row ?? null;
}

export type CrawlFileOutcome = "new" | "updated" | "unchanged";

/**
 * Atomically bump one of the per-file outcome counters on a run. The
 * file-ingest worker calls this once per linked file as it finishes — these
 * land *after* the run is already `completed` (files process off-queue) and
 * race across concurrent file workers, so they go through SQL (`col + 1`)
 * rather than a read-modify-write. `files_enqueued` (set up-front by the crawl
 * runner) is the eventual sum of these three plus skipped/failed files.
 */
export async function recordCrawlFileOutcome(
  runId: string,
  outcome: CrawlFileOutcome,
): Promise<void> {
  const set =
    outcome === "new"
      ? { filesNew: sql`${crawlRun.filesNew} + 1` }
      : outcome === "updated"
        ? { filesUpdated: sql`${crawlRun.filesUpdated} + 1` }
        : { filesUnchanged: sql`${crawlRun.filesUnchanged} + 1` };
  await db.update(crawlRun).set(set).where(eq(crawlRun.id, runId));
}

/**
 * Per-URL outcomes for one run, ordered failures-first so the operator
 * lands on the rows they probably care about. Within each group rows are
 * stable by URL alphabetically.
 *
 * Failure-first ordering: indexing_error → fetch_error → timeout →
 * http_error → skipped_robots → skipped_unavailable → unchanged → indexed.
 */
export async function listRunPagesForRun(runId: string): Promise<CrawlRunPageRow[]> {
  return db
    .select()
    .from(crawlRunPage)
    .where(eq(crawlRunPage.crawlRunId, runId))
    .orderBy(
      sql`CASE ${crawlRunPage.status}
        WHEN 'indexing_error' THEN 0
        WHEN 'fetch_error'    THEN 1
        WHEN 'timeout'        THEN 2
        WHEN 'http_error'     THEN 3
        WHEN 'skipped_robots' THEN 4
        WHEN 'skipped_unavailable' THEN 5
        WHEN 'unchanged'      THEN 6
        WHEN 'indexed'        THEN 7
        ELSE 8
      END`,
      crawlRunPage.url,
    );
}

/**
 * Per-status counts for one run — what the "✓ 124 indexed · 3 unchanged
 * · 1 indexing_error" summary chip on the Run history row reads from.
 * Single grouped query.
 */
export async function runPageCountsByStatus(runId: string): Promise<RunPageCounts> {
  const rows = await db
    .select({
      status: crawlRunPage.status,
      count: sql<number>`COUNT(*)::int`,
    })
    .from(crawlRunPage)
    .where(eq(crawlRunPage.crawlRunId, runId))
    .groupBy(crawlRunPage.status);

  const out = emptyCounts();
  for (const r of rows) out[r.status] = r.count;
  return out;
}

/**
 * Counts for a list of runs in one query — used by the run-history table so
 * the per-row summary chips don't trigger N round-trips.
 */
/**
 * Last crawl-run status for each page URL belonging to a source.
 * Uses the most recent run that touched each URL.
 */
export async function lastRunStatusByUrl(
  sourceId: string,
): Promise<Map<string, CrawlRunPageStatus>> {
  const rows = await db.execute<{ url: string; status: CrawlRunPageStatus }>(sql`
    SELECT DISTINCT ON (crp.url) crp.url, crp.status
    FROM crawl_run_page crp
    JOIN crawl_run cr ON cr.id = crp.crawl_run_id
    WHERE cr.crawl_source_id = ${sourceId}
    ORDER BY crp.url, crp.recorded_at DESC
  `);
  const out = new Map<string, CrawlRunPageStatus>();
  for (const r of rows) out.set(r.url, r.status);
  return out;
}

export async function runPageCountsForRuns(runIds: string[]): Promise<Map<string, RunPageCounts>> {
  if (runIds.length === 0) return new Map();
  const rows = await db
    .select({
      runId: crawlRunPage.crawlRunId,
      status: crawlRunPage.status,
      count: sql<number>`COUNT(*)::int`,
      newPages: sql<number>`COUNT(*) FILTER (WHERE ${crawlRunPage.isNewPage})::int`,
    })
    .from(crawlRunPage)
    .where(inArray(crawlRunPage.crawlRunId, runIds))
    .groupBy(crawlRunPage.crawlRunId, crawlRunPage.status);

  const out = new Map<string, RunPageCounts>();
  for (const id of runIds) out.set(id, emptyCounts());
  for (const r of rows) {
    const counts = out.get(r.runId);
    if (counts) {
      counts[r.status] = r.count;
      counts.newPages += r.newPages;
    }
  }
  return out;
}

export type LiveRunsAggregate = {
  jobs: number;
  sources: number;
  processed: number;
  /** Summed `pagesToCrawl`, or null when any in-flight run's extent is unknown. */
  total: number | null;
  newPages: number;
  updated: number;
  unchanged: number;
  skipped: number;
  errors: number;
  files: number;
};

/**
 * Combined progress across every in-flight (queued/running) run in the
 * deployment — feeds the crawls-index live summary. Returns null when nothing
 * is running. `total` is the summed `pagesToCrawl` only when *every* in-flight
 * run has a known extent; otherwise null (indeterminate) so we never render a
 * misleading aggregate percentage.
 */
export async function liveRunsAggregate(): Promise<LiveRunsAggregate | null> {
  const runs = await db
    .select({
      id: crawlRun.id,
      crawlSourceId: crawlRun.crawlSourceId,
      pagesToCrawl: crawlRun.pagesToCrawl,
      filesNew: crawlRun.filesNew,
    })
    .from(crawlRun)
    .where(inArray(crawlRun.status, ["queued", "running"]));

  if (runs.length === 0) return null;

  const counts = await runPageCountsForRuns(runs.map((r) => r.id));

  let processed = 0;
  let total = 0;
  let newPages = 0;
  let updated = 0;
  let unchanged = 0;
  let skipped = 0;
  let errors = 0;
  let files = 0;
  let allHaveTotal = true;

  for (const run of runs) {
    const c = counts.get(run.id);
    const runNew = c?.newPages ?? 0;
    const runIndexed = c?.indexed ?? 0;
    const runUnchanged = c?.unchanged ?? 0;
    const runSkipped = (c?.skipped_robots ?? 0) + (c?.skipped_unavailable ?? 0);
    const runErrors = c ? c.http_error + c.timeout + c.fetch_error + c.indexing_error : 0;
    newPages += runNew;
    updated += runIndexed - runNew;
    unchanged += runUnchanged;
    skipped += runSkipped;
    errors += runErrors;
    files += run.filesNew ?? 0;
    processed += runIndexed + runUnchanged + runSkipped + runErrors;
    if (run.pagesToCrawl != null) total += run.pagesToCrawl;
    else allHaveTotal = false;
  }

  return {
    jobs: runs.length,
    sources: new Set(runs.map((r) => r.crawlSourceId)).size,
    processed,
    total: allHaveTotal ? total : null,
    newPages,
    updated,
    unchanged,
    skipped,
    errors,
    files,
  };
}

export type RunCost = { costTotal: number; currency: string };

export async function runCostsForRuns(runIds: string[]): Promise<Map<string, RunCost>> {
  if (runIds.length === 0) return new Map();
  const rows = await db
    .select({
      runId: usageEvent.crawlRunId,
      currency: usageEvent.costCurrency,
      costTotal: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
    })
    .from(usageEvent)
    .where(
      and(
        inArray(usageEvent.crawlRunId, runIds),
        isNotNull(usageEvent.crawlRunId),
        sql`${usageEvent.costCurrency} IS NOT NULL`,
      ),
    )
    .groupBy(usageEvent.crawlRunId, usageEvent.costCurrency);

  const out = new Map<string, RunCost>();
  for (const r of rows) {
    if (!r.runId || !r.currency) continue;
    const existing = out.get(r.runId);
    if (!existing || r.costTotal > existing.costTotal) {
      out.set(r.runId, { costTotal: r.costTotal, currency: r.currency });
    }
  }
  return out;
}

export async function cancelRun(
  runId: string,
): Promise<"cancelled" | "not-found" | "not-cancellable"> {
  const [run] = await db.select().from(crawlRun).where(eq(crawlRun.id, runId)).limit(1);
  if (!run) return "not-found";
  if (run.status !== "queued" && run.status !== "running") return "not-cancellable";

  if (run.status === "queued") {
    const job = await crawlQueue().getJob(`run-${runId}`);
    if (job) await job.remove();
    await db
      .update(crawlRun)
      .set({ status: "cancelled", finishedAt: new Date(), terminationReason: "cancelled" })
      .where(eq(crawlRun.id, runId));
    log.info({ runId, markedCancelled: true }, "crawl run cancel requested");
    return "cancelled";
  }

  await requestCancel(runId);
  const [updated] = await db
    .update(crawlRun)
    .set({ status: "cancelled", finishedAt: new Date(), terminationReason: "cancelled" })
    .where(and(eq(crawlRun.id, runId), eq(crawlRun.status, "running")))
    .returning({ id: crawlRun.id });
  log.info({ runId, markedCancelled: Boolean(updated) }, "crawl run cancel requested");
  return "cancelled";
}

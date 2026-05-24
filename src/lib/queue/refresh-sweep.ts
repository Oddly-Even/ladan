/**
 * Deployment-wide refresh sweep.
 *
 * One BullMQ repeatable job (`refresh-sweep`, every 1 min) ticks the
 * sweep handler. The handler scans for `crawl_source` rows whose
 * `next_refresh_at` has passed and enqueues a `run-once` job per match.
 *
 * Cadence shape: every source's `next_refresh_at` is set to
 * `NOW() + refresh_interval_minutes + jitter(0, 30min)` after each
 * crawl completes (terminal outcome, success or failure). Newly inserted
 * sources get `NOW() + jitter(0, 30min)` so the first sweep picks them
 * up promptly. The per-source gate prevents thrashing — a 1-min tick is
 * cheap because most sources are not yet due.
 *
 * No per-tick LIMIT — BullMQ worker `concurrency` is the actual
 * backpressure mechanism. If 5000 sources are overdue, the queue
 * buffers them and the worker drains at its configured rate.
 */
import { lte } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { crawlSource } from "@/lib/db/schema";
import { enqueueRun } from "@/lib/sources/crawl-runs";
import { logger } from "@/lib/logger";
import { crawlQueue } from "./queues";

const SWEEP_SCHEDULER_ID = "refresh-sweep";
const SWEEP_INTERVAL_MS = 60_000;

/**
 * Register (or upsert) the repeatable scheduler. Idempotent — safe to call
 * on every worker startup.
 */
export async function registerRefreshSweep(): Promise<void> {
  await crawlQueue().upsertJobScheduler(
    SWEEP_SCHEDULER_ID,
    { every: SWEEP_INTERVAL_MS, immediately: false },
    { name: "sweep", data: { crawlSourceId: "" } },
  );
}

/**
 * Tick handler. Called by the worker when a `sweep` job fires.
 * Selects overdue sources and enqueues run-once jobs for them.
 */
export async function runRefreshSweep(): Promise<{ enqueued: number }> {
  const log = logger.child({ component: "refresh-sweep" });
  const stale = await db
    .select({ id: crawlSource.id })
    .from(crawlSource)
    .where(lte(crawlSource.nextRefreshAt, new Date()));

  for (const s of stale) {
    await enqueueRun(s.id);
  }

  log.info({ enqueued: stale.length }, "sweep tick complete");
  return { enqueued: stale.length };
}

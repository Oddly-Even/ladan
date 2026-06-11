/**
 * Per-source health classifier. Pure — no DB calls — so it can run cheaply
 * inside list/card renders. Callers load the rows once and feed them in.
 *
 *  - `paused`:    operator paused the source. Wins over every other kind —
 *                 a paused source is never attention-worthy.
 *  - `never-run`: no terminal `crawl_run` has ever finished for this source.
 *  - `stuck`:     a `crawl_run` is in `running` and has been so for more than
 *                 `STUCK_MULTIPLIER × p95DurationMs` (or `STUCK_FALLBACK_MS`
 *                 when no p95 is known yet). Almost always means the worker
 *                 crashed mid-job.
 *  - `overdue`:   `nextRefreshAt + grace < now` and nothing is currently
 *                 running. The sweep should have re-enqueued by now —
 *                 either the worker is down or the queue is jammed.
 *  - `partial`:   most recent terminal run was `partial` or `failed`. Data
 *                 in the collection is incomplete.
 *  - `ok`:        nothing wrong.
 */
import type { CrawlRunRow, CrawlSourceRow } from "@/lib/providers/types";

export type SourceHealthKind = "ok" | "partial" | "overdue" | "stuck" | "never-run" | "paused";

export type SourceHealth = {
  kind: SourceHealthKind;
  /** Operator-facing English fragment that explains the badge. Short. */
  reason: string;
};

export type ComputeSourceHealthInput = {
  source: Pick<
    CrawlSourceRow,
    "refreshIntervalMinutes" | "nextRefreshAt" | "autoRefresh" | "paused"
  >;
  /** Most recent terminal (completed | failed) run, or null if none exists. */
  lastRun: CrawlRunRow | null;
  /** A `queued` or `running` row for this source, if any. */
  runningRun: CrawlRunRow | null;
  /**
   * P95 of recent successful run duration in ms. Null when not enough
   * history exists — we fall back to a fixed 30-minute ceiling.
   */
  p95DurationMs: number | null;
  /** Defaults to `Date.now()`; injectable for tests. */
  now?: number;
};

import { loadConfig } from "@/lib/config";

const STUCK_MULTIPLIER = 2;
const MIN_OVERDUE_GRACE_MS = 15 * 60_000;

export function computeSourceHealth(input: ComputeSourceHealthInput): SourceHealth {
  const now = input.now ?? Date.now();
  const { source, lastRun, runningRun, p95DurationMs } = input;

  // Paused wins over everything: the operator deliberately stopped this
  // source, so a stale nextRefreshAt or lingering run is expected.
  if (source.paused) {
    return { kind: "paused", reason: "Paused by operator" };
  }

  // Stuck takes priority — a runaway worker is the most-actionable failure.
  if (runningRun && runningRun.status === "running" && runningRun.startedAt) {
    const elapsedMs = now - runningRun.startedAt.getTime();
    const fallbackMs = loadConfig().HEALTH_STUCK_FALLBACK_MINUTES * 60_000;
    const ceiling = p95DurationMs ? p95DurationMs * STUCK_MULTIPLIER : fallbackMs;
    if (elapsedMs > ceiling) {
      return {
        kind: "stuck",
        reason: `Run has been active for ${Math.round(elapsedMs / 60_000)} min — exceeds ${Math.round(ceiling / 60_000)} min ceiling`,
      };
    }
  }

  // Overdue: sweep failed to re-enqueue. Skip when a run is in flight, and
  // skip entirely for manual sources — they are crawled only on demand, so a
  // long-past nextRefreshAt is expected, not a missed sweep.
  if (!runningRun && source.autoRefresh) {
    const intervalMs = source.refreshIntervalMinutes * 60_000;
    const graceMs = Math.max(MIN_OVERDUE_GRACE_MS, Math.floor(intervalMs * 0.5));
    if (source.nextRefreshAt.getTime() + graceMs < now) {
      const overdueByMin = Math.round((now - source.nextRefreshAt.getTime()) / 60_000);
      return {
        kind: "overdue",
        reason: `Next refresh was due ${overdueByMin} min ago`,
      };
    }
  }

  if (!lastRun || (!lastRun.finishedAt && lastRun.status !== "failed")) {
    if (runningRun) {
      return { kind: "ok", reason: "First run in flight" };
    }
    return { kind: "never-run", reason: "Has not been crawled yet" };
  }

  if (lastRun.status === "failed") {
    return { kind: "partial", reason: lastRun.error ?? "Last run failed" };
  }
  // `sitemap_unchanged` is a healthy short-circuit, not a degraded run —
  // the sitemap hash matched the previous load so there was nothing to
  // refetch. Only treat true partial/failed terminations as attention-
  // worthy.
  if (
    lastRun.status === "completed" &&
    lastRun.terminationReason &&
    lastRun.terminationReason !== "ok" &&
    lastRun.terminationReason !== "sitemap_unchanged"
  ) {
    return {
      kind: "partial",
      reason: `Last run finished with reason: ${lastRun.terminationReason}`,
    };
  }

  return { kind: "ok", reason: "Healthy" };
}

/** Convenience: badge kinds that should pull the operator's attention. */
export function isAttentionKind(kind: SourceHealthKind): boolean {
  return kind === "partial" || kind === "overdue" || kind === "stuck";
}

"use client";

import { useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { CircleCheck } from "lucide-react";
import { Card } from "@/components/ui/card";
import { RunStatusPill } from "@/app/[locale]/(app)/_components/run-status-pill";
import { Chip, ProgressBar } from "@/app/[locale]/(app)/crawls/_components/run-progress-parts";
import { formatCost } from "@/lib/format";
import { useRunPoll } from "./run-poll-context";
import { RunDuration } from "./run-duration";

/**
 * First-fold live-progress card. Shown directly under the page header while a
 * crawl run is active (queued/running) so operators see pages X/Y, files, and
 * errors without scrolling to the recent-runs table.
 *
 * When the tracked run finishes we keep the card mounted in a terminal state
 * (bar fills green on success, tinted on failure/cancel) rather than vanishing
 * — a satisfying "done" beat. We remember the run id we were watching, so the
 * completion state survives the soft `router.refresh()` but clears on the next
 * hard page load (a fresh mount has no tracked id and an old completed run in
 * the list won't resurrect the banner). Idle with no tracked run → renders
 * nothing (zero DOM, no layout shift). Counts mirror the table's arithmetic so
 * the two surfaces agree; this is glance-only (the table stays the drill-down).
 */
export function LiveRunProgress() {
  const t = useTranslations("Sources.detail");
  const format = useFormatter();
  const { runs } = useRunPoll();

  const activeRun = runs.find((r) => r.status === "queued" || r.status === "running");
  // Remember the run we're watching. Setting state during render (guarded so it
  // converges) is React's documented "store info from previous renders" pattern.
  // `trackedId` survives the soft `router.refresh()` and resets on a hard reload
  // — so a completed run only lingers if we actually watched it run this session.
  const [trackedId, setTrackedId] = useState<string | null>(null);
  if (activeRun && activeRun.id !== trackedId) setTrackedId(activeRun.id);

  // The active run, or — once it finishes — the same run now in a terminal state.
  const run = activeRun ?? (trackedId ? runs.find((r) => r.id === trackedId) : undefined);
  if (!run) return null;

  const c = run.counts;
  const newPages = c?.newPages ?? 0;
  const updated = c ? c.indexed - newPages : 0;
  const unchanged = c?.unchanged ?? 0;
  const skipped = (c?.skipped_robots ?? 0) + (c?.skipped_unavailable ?? 0);
  const errors = c ? c.http_error + c.timeout + c.fetch_error + c.indexing_error : 0;
  const files = run.filesEnqueued ?? 0;
  const processed = newPages + updated + unchanged + skipped + errors;
  const total = run.pagesToCrawl;
  const hasTotal = total != null && total > 0;
  const pct = hasTotal ? Math.min(100, Math.round((processed / total) * 100)) : 0;

  const running = run.status === "running";
  const finished = !running && run.status !== "queued";
  // Indeterminate (pulsing) bar only while we genuinely don't know the extent:
  // queued, or running before `pagesToCrawl` is known. A finished run is never
  // indeterminate.
  const indeterminate = run.status === "queued" || (running && !hasTotal);

  // Terminal fill: full green on success; the reached fraction tinted on
  // failure/cancel (or full if we never learned the total).
  let fillPct = pct;
  let fillClass = "bg-brand";
  if (run.status === "completed") {
    fillPct = 100;
    fillClass = "bg-success";
  } else if (run.status === "failed") {
    fillPct = hasTotal ? pct : 100;
    fillClass = "bg-destructive";
  } else if (run.status === "cancelled") {
    fillPct = hasTotal ? pct : 100;
    fillClass = "bg-muted-foreground/50";
  }

  return (
    <Card className="mb-6 grid gap-3 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <RunStatusPill status={run.status} terminationReason={run.terminationReason} />
        {run.status === "completed" ? (
          <CircleCheck
            className="text-success animate-in fade-in zoom-in size-4 duration-500"
            aria-hidden
          />
        ) : null}
        <span className="text-muted-foreground font-mono text-[12px]">
          <RunDuration run={run} />
        </span>
        <span className="ml-auto font-mono text-[12px]">
          {run.cost ? (
            <>
              <span className="text-muted-foreground mr-1.5">{t("runCol.cost")}</span>
              {formatCost(run.cost.costTotal, run.cost.currency, format)}
            </>
          ) : null}
        </span>
      </div>

      <div className="grid gap-1">
        <ProgressBar
          indeterminate={indeterminate}
          fillPct={fillPct}
          fillClass={fillClass}
          ariaText={t("liveRun.pagesProcessed")}
        />
        <div className="text-muted-foreground font-mono text-[11px]">
          {indeterminate
            ? `${format.number(processed)} ${t("liveRun.pagesProcessed")}`
            : finished
              ? hasTotal
                ? `${format.number(processed)}/${format.number(total)}`
                : `${format.number(processed)} ${t("liveRun.pagesProcessed")}`
              : `${format.number(processed)}/${format.number(total!)} · ${pct}%`}
        </div>
      </div>

      <div className="flex flex-wrap gap-x-5 gap-y-1">
        <Chip label={t("runCol.new")} value={format.number(newPages)} />
        <Chip label={t("runCol.updated")} value={format.number(updated)} />
        <Chip label={t("runCol.unchanged")} value={format.number(unchanged)} muted />
        <Chip label={t("runCol.skipped")} value={format.number(skipped)} muted />
        <Chip
          label={t("runCol.errors")}
          value={format.number(errors)}
          className={errors > 0 ? "text-destructive" : undefined}
        />
        <Chip label={t("runCol.files")} value={format.number(files)} />
      </div>
    </Card>
  );
}

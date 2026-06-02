"use client";

import { useEffect, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { useRouter } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { liveRunsAggregateAction } from "@/app/actions/sources";
import type { LiveRunsAggregate } from "@/lib/sources/crawl-runs";
import { Chip, ProgressBar } from "./run-progress-parts";

/**
 * Combined live-progress banner for the crawls index: one card summing every
 * in-flight (queued/running) run across the deployment, so an operator sees
 * overall crawl activity in the first fold without opening each source. Renders
 * nothing when nothing is running. Reuses the same bar + chips as the per-source
 * card (`LiveRunProgress`). Self-polling — there's no shared run context here.
 *
 * Cadence: 5 s while jobs are running, 10 s otherwise (to notice new jobs),
 * paused while the tab is hidden. When the job count changes (a run started or
 * finished) it triggers `router.refresh()` so the summary tiles and table below
 * pick up the new state.
 */
export function LiveRunsSummary() {
  const t = useTranslations("Sources.index");
  const tRun = useTranslations("Sources.detail");
  const format = useFormatter();
  const router = useRouter();
  const [agg, setAgg] = useState<LiveRunsAggregate | null>(null);

  useEffect(() => {
    let alive = true;
    let prevJobs = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    function schedule(ms: number) {
      if (timer) clearTimeout(timer);
      timer = setTimeout(poll, ms);
    }
    async function poll() {
      if (document.hidden) return; // resumed by the visibility handler
      try {
        const next = await liveRunsAggregateAction();
        if (!alive) return;
        setAgg(next);
        const jobs = next?.jobs ?? 0;
        if (jobs !== prevJobs) router.refresh(); // a run started/finished
        prevJobs = jobs;
        schedule(jobs > 0 ? 5_000 : 10_000);
      } catch {
        if (alive) schedule(10_000);
      }
    }
    function onVisibility() {
      if (document.hidden) {
        if (timer) clearTimeout(timer);
        timer = null;
      } else {
        poll();
      }
    }
    document.addEventListener("visibilitychange", onVisibility);
    poll();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [router]);

  if (!agg) return null;

  const { jobs, sources, processed, total, newPages, updated, unchanged, skipped, errors, files } =
    agg;
  const hasTotal = total != null && total > 0;
  const pct = hasTotal ? Math.min(100, Math.round((processed / total) * 100)) : 0;

  return (
    <Card className="grid gap-3 px-4 py-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Loader2 className="text-brand size-4 animate-spin" aria-hidden />
        <span className="text-[13px] font-medium tracking-[-0.01em]">
          {t("liveSummary.title", { count: jobs })}
        </span>
        <span className="text-muted-foreground text-[12px]">
          {t("liveSummary.acrossSources", { count: sources })}
        </span>
      </div>

      <div className="grid gap-1">
        <ProgressBar
          indeterminate={!hasTotal}
          fillPct={pct}
          ariaText={tRun("liveRun.pagesProcessed")}
        />
        <div className="text-muted-foreground font-mono text-[11px]">
          {hasTotal
            ? `${format.number(processed)}/${format.number(total)} · ${pct}%`
            : `${format.number(processed)} ${tRun("liveRun.pagesProcessed")}`}
        </div>
      </div>

      <div className="flex flex-wrap gap-x-5 gap-y-1">
        <Chip label={tRun("runCol.new")} value={format.number(newPages)} />
        <Chip label={tRun("runCol.updated")} value={format.number(updated)} />
        <Chip label={tRun("runCol.unchanged")} value={format.number(unchanged)} muted />
        <Chip label={tRun("runCol.skipped")} value={format.number(skipped)} muted />
        <Chip
          label={tRun("runCol.errors")}
          value={format.number(errors)}
          className={errors > 0 ? "text-destructive" : undefined}
        />
        <Chip label={tRun("runCol.files")} value={format.number(files)} />
      </div>
    </Card>
  );
}

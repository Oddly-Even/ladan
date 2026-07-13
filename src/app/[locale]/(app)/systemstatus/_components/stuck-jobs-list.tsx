"use client";

import { useState, useTransition } from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { Play, Timer } from "lucide-react";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { promoteDelayedJobAction } from "@/app/actions/health";
import type { StuckJobRow } from "@/lib/queue/health";

/**
 * "Väntande omkörningar" — retry-backoff jobs that already failed once and are
 * waiting out their delay. Unlike the failed list, the action here is genuinely
 * per-job (`promoteDelayedJobAction` promotes one job handle), so the operator
 * chooses exactly what runs now. Scheduler ticks never appear here.
 */
export function StuckJobsList({ jobs, canManage }: { jobs: StuckJobRow[]; canManage: boolean }) {
  const t = useTranslations("SystemStatus.stuckJobs");
  const tQueue = useTranslations("SystemStatus.queueLabel");
  const format = useFormatter();
  const now = useNow();
  const router = useRouter();
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  function runNow(job: StuckJobRow) {
    setPendingId(job.jobId);
    startTransition(async () => {
      try {
        const res = await promoteDelayedJobAction(job.queue, job.jobId);
        if (res.promoted) toast.success(t("promoted", { label: job.label }));
        else toast.info(t("alreadyRan"));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("promoteFailed"));
      } finally {
        setPendingId(null);
      }
    });
  }

  if (jobs.length === 0) {
    return (
      <Card className="px-4 py-8 text-center">
        <p className="text-muted-foreground text-[12px]">{t("empty")}</p>
      </Card>
    );
  }

  return (
    <Card className="divide-border-subtle divide-y overflow-hidden p-0">
      {jobs.map((job) => {
        const busy = pendingId === job.jobId;
        return (
          <div key={`${job.queue}-${job.jobId}`} className="flex items-center gap-4 px-4 py-3">
            <span
              className="bg-warning-muted text-warning flex size-9 shrink-0 items-center justify-center rounded-lg"
              aria-hidden
            >
              <Timer className="size-4" strokeWidth={1.75} />
            </span>
            <div className="grid min-w-0 flex-1 gap-0.5">
              <div className="flex items-center gap-2">
                <span className="text-foreground truncate text-[13px] font-medium">
                  {job.label}
                </span>
                <span className="text-muted-foreground/80 border-border shrink-0 rounded border px-1.5 py-px text-[9.5px] font-medium tracking-wide uppercase">
                  {tQueue.has(job.queue) ? tQueue(job.queue) : job.queue}
                </span>
              </div>
              <p className="text-muted-foreground truncate font-mono text-[11.5px]">
                {t("attempts", { count: job.attemptsMade })}
                {job.nextRunAt
                  ? ` · ${t("nextRun", { at: format.relativeTime(new Date(job.nextRunAt), now) })}`
                  : ""}
              </p>
            </div>
            {canManage ? (
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                disabled={busy}
                onClick={() => runNow(job)}
              >
                <Play className="size-3.5" strokeWidth={1.75} />
                {busy ? t("promoting") : t("runNow")}
              </Button>
            ) : null}
          </div>
        );
      })}
    </Card>
  );
}

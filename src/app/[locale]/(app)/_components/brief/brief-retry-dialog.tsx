"use client";

import { useEffect, useState } from "react";
import { ArrowRight, RefreshCcw, Timer } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Link, useRouter } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Skeleton } from "@/components/ui/skeleton";
import { listRetryableJobsAction, retryFailedQueueJobsAction } from "@/app/actions/health";
import type { FailedJobRow, StuckJobRow } from "@/lib/queue/health";

type RetryableJobs = { failed: FailedJobRow[]; stuck: StuckJobRow[] };

/**
 * Confirm-first re-run for Morgonbriefen: fetches the LIVE list of what a
 * "kör om" would touch (failed jobs + stuck retry-backoffs, same labels as
 * /systemstatus) and only runs the batch after the operator has seen it.
 * No blind mass action — and the systemstatus deep link is always one click
 * away for per-job control.
 */
export function BriefRetryDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("Brief.retryDialog");
  const tQueue = useTranslations("SystemStatus.queueLabel");
  const router = useRouter();
  const [jobs, setJobs] = useState<RetryableJobs | null>(null);
  const [busy, setBusy] = useState(false);

  // Fetch on open; the close handler clears the list so a reopen shows the
  // skeleton and refetches instead of flashing stale jobs.
  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    listRetryableJobsAction()
      .then((res) => {
        if (!cancelled) setJobs(res);
      })
      .catch(() => {
        if (!cancelled) setJobs({ failed: [], stuck: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  function handleOpenChange(next: boolean) {
    onOpenChange(next);
    if (!next) setJobs(null);
  }

  const queues = jobs
    ? [...new Set([...jobs.failed.map((j) => j.queue), ...jobs.stuck.map((j) => j.queue)])]
    : [];
  const total = (jobs?.failed.length ?? 0) + (jobs?.stuck.length ?? 0);

  async function runAll() {
    setBusy(true);
    try {
      const results = await Promise.all(queues.map((q) => retryFailedQueueJobsAction(q)));
      const count = results.reduce((n, r) => n + r.retried + r.promoted, 0);
      toast.success(t("done", { count }));
      handleOpenChange(false);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("failed"));
    } finally {
      setBusy(false);
    }
  }

  const queueTag = (queue: string) => (
    <span className="text-muted-foreground/80 border-border shrink-0 rounded border px-1.5 py-px text-[9.5px] font-medium tracking-wide uppercase">
      {tQueue.has(queue) ? tQueue(queue) : queue}
    </span>
  );

  return (
    <Dialog open={open} onOpenChange={handleOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{t("title")}</DialogTitle>
          <DialogDescription>{t("intro")}</DialogDescription>
        </DialogHeader>

        {jobs === null ? (
          <div className="grid gap-2">
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
          </div>
        ) : total === 0 ? (
          <p className="text-muted-foreground text-[13px]">{t("empty")}</p>
        ) : (
          <div className="divide-border-soft border-border-soft grid max-h-64 divide-y overflow-y-auto rounded-lg border">
            {jobs.failed.map((job, i) => (
              <div key={`f-${job.queue}-${i}`} className="flex items-center gap-2.5 px-3 py-2">
                <RefreshCcw
                  className="text-destructive size-3.5 shrink-0"
                  strokeWidth={1.75}
                  aria-hidden
                />
                <span className="text-foreground min-w-0 flex-1 truncate text-[13px]">
                  {job.label}
                </span>
                {queueTag(job.queue)}
              </div>
            ))}
            {jobs.stuck.map((job) => (
              <div
                key={`s-${job.queue}-${job.jobId}`}
                className="flex items-center gap-2.5 px-3 py-2"
              >
                <Timer className="text-warning size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
                <span className="text-foreground min-w-0 flex-1 truncate text-[13px]">
                  {job.label}
                </span>
                {queueTag(job.queue)}
              </div>
            ))}
          </div>
        )}

        <DialogFooter className="items-center gap-3 sm:justify-between">
          <Link
            href="/systemstatus"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-brand-ring inline-flex items-center gap-1 rounded-sm text-[12px] transition-colors outline-none focus-visible:ring-2"
          >
            {t("systemStatusLink")}
            <ArrowRight className="size-3.5" strokeWidth={1.75} aria-hidden />
          </Link>
          <div className="flex items-center gap-2">
            <Button variant="outline" onClick={() => handleOpenChange(false)}>
              {t("cancel")}
            </Button>
            {total > 0 ? (
              <Button disabled={busy || jobs === null} onClick={runAll}>
                {busy ? t("running") : t("confirm", { count: total })}
              </Button>
            ) : null}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

"use client";

import { useState, useTransition } from "react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { FileText, Globe, RefreshCcw } from "lucide-react";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { retryFailedQueueJobsAction } from "@/app/actions/health";
import type { FailedJobRow } from "@/lib/queue/health";

/**
 * Newest-first failed jobs across every queue. Retry is queue-level (reuses
 * the existing `retryFailedQueueJobsAction`): re-running one job re-runs every
 * failed job on its queue, so the button is labelled per row but acts per queue.
 * Per-job dismiss is intentionally deferred — it needs job-handle plumbing we
 * haven't built.
 */
export function FailedJobsList({ jobs, canManage }: { jobs: FailedJobRow[]; canManage: boolean }) {
  const t = useTranslations("SystemStatus.failedJobs");
  const tQueue = useTranslations("SystemStatus.queueLabel");
  const format = useFormatter();
  const now = useNow();
  const router = useRouter();
  const [pendingQueue, setPendingQueue] = useState<string | null>(null);
  const [, startTransition] = useTransition();

  function retry(queue: string) {
    setPendingQueue(queue);
    startTransition(async () => {
      try {
        const res = await retryFailedQueueJobsAction(queue);
        toast.success(t("retried", { count: res.retried }));
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Retry failed");
      } finally {
        setPendingQueue(null);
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
      {jobs.map((job, i) => {
        const Icon = job.queue === "file-ingest" ? FileText : Globe;
        const busy = pendingQueue === job.queue;
        return (
          <div key={`${job.queue}-${i}`} className="flex items-center gap-4 px-4 py-3">
            <span
              className="bg-destructive-muted text-destructive flex size-9 shrink-0 items-center justify-center rounded-lg"
              aria-hidden
            >
              <Icon className="size-4" strokeWidth={1.75} />
            </span>
            <div className="grid min-w-0 flex-1 gap-0.5">
              <div className="flex items-center gap-2">
                <span className="text-foreground truncate text-[13px] font-medium">
                  {job.label}
                </span>
                <span className="text-muted-foreground/80 border-border shrink-0 rounded border px-1.5 py-px text-[9.5px] font-medium tracking-wide uppercase">
                  {tQueue(job.queue)}
                </span>
              </div>
              <p className="text-destructive truncate font-mono text-[11.5px]">{job.error}</p>
            </div>
            {job.failedAt ? (
              <span className="text-muted-foreground shrink-0 text-[11px]">
                {format.relativeTime(new Date(job.failedAt), now)}
              </span>
            ) : null}
            {canManage ? (
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                disabled={busy}
                onClick={() => retry(job.queue)}
              >
                <RefreshCcw className={cn("size-3.5", busy && "animate-spin")} strokeWidth={1.75} />
                {busy ? t("retrying") : t("retry")}
              </Button>
            ) : null}
          </div>
        );
      })}
    </Card>
  );
}

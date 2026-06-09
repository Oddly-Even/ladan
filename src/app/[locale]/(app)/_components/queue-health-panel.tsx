"use client";

import { useState, useTransition } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertTriangle, CheckCircle2, ListChecks, Loader2, RotateCcw } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { retryFailedQueueJobsAction } from "@/app/actions/health";
import type { QueueHealthRow } from "@/lib/queue/health";

// Queue names carry a hyphen (`file-ingest`); map to a flat i18n key segment.
const LABEL_KEY: Record<QueueHealthRow["name"], string> = {
  crawl: "crawl",
  "file-ingest": "fileIngest",
  reconcile: "reconcile",
  migrate: "migrate",
  eval: "eval",
};

function hasActivity(r: QueueHealthRow): boolean {
  return r.active + r.waiting + r.delayed + r.failed > 0;
}

export function QueueHealthPanel({
  rows,
  canManage,
}: {
  rows: QueueHealthRow[];
  canManage: boolean;
}) {
  const t = useTranslations("Dashboard.queues");
  // Failed queues first, then anything else with work in flight.
  const active = rows
    .filter(hasActivity)
    .sort((a, b) => b.failed - a.failed || b.active - a.active);

  return (
    <Card className="grid content-start gap-3 p-5">
      <div className="flex items-center gap-2">
        <ListChecks className="text-muted-foreground size-4" strokeWidth={1.75} />
        <span className="text-foreground text-[13px] font-medium">{t("title")}</span>
      </div>
      {active.length === 0 ? (
        <div className="text-muted-foreground flex items-center gap-2 text-[13px]">
          <CheckCircle2 className="text-success size-4" strokeWidth={1.75} />
          {t("idle")}
        </div>
      ) : (
        <div className="grid gap-2.5">
          {active.map((row) => (
            <QueueRow key={row.name} row={row} canManage={canManage} />
          ))}
        </div>
      )}
    </Card>
  );
}

function QueueRow({ row, canManage }: { row: QueueHealthRow; canManage: boolean }) {
  const t = useTranslations("Dashboard.queues");
  const format = useFormatter();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [done, setDone] = useState(false);

  const failing = row.failed > 0;
  const label = t(`names.${LABEL_KEY[row.name]}`);

  function onRetry() {
    startTransition(async () => {
      try {
        const { retried } = await retryFailedQueueJobsAction(row.name);
        toast.success(t("retried", { count: retried }));
        setDone(true);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("retryFailed"));
      }
    });
  }

  return (
    <div
      className={cn(
        "grid gap-2 rounded-lg border p-3",
        failing ? "border-destructive/30 bg-destructive/5" : "border-border-subtle",
      )}
    >
      <div className="flex flex-wrap items-center gap-2">
        {failing ? (
          <AlertTriangle className="text-destructive size-4 shrink-0" strokeWidth={1.75} />
        ) : (
          <CheckCircle2 className="text-success size-4 shrink-0" strokeWidth={1.75} />
        )}
        <span className="text-foreground text-[13px] font-medium">{label}</span>
        {failing ? (
          <Badge variant="destructive" className="tabular-nums">
            {t("failed", {
              count: row.failed,
              rate: format.number(row.errorRate, { style: "percent", maximumFractionDigits: 0 }),
            })}
          </Badge>
        ) : null}
        <span className="text-muted-foreground ml-auto font-mono text-[11px] tabular-nums">
          {t("counts", { active: row.active, waiting: row.waiting, delayed: row.delayed })}
        </span>
      </div>

      {failing && row.affected.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {row.affected.map((a) => (
            <Badge key={a} variant="soft" className="max-w-[14rem] truncate font-mono text-[10px]">
              {a}
            </Badge>
          ))}
          {row.affectedOverflow > 0 ? (
            <span className="text-muted-foreground text-[11px]">
              {t("more", { count: row.affectedOverflow })}
            </span>
          ) : null}
        </div>
      ) : null}

      {failing && canManage ? (
        <div>
          <Button
            type="button"
            size="sm"
            variant="outline"
            onClick={onRetry}
            disabled={pending || done}
          >
            {pending ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <RotateCcw className="size-3.5" />
            )}
            {done ? t("rerunDone") : t("rerun")}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

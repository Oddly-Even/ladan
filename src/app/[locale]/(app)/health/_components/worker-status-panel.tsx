"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";

const POLL_INTERVAL_MS = 5_000;

type QueueStatus = {
  name: string;
  active: number;
  waiting: number;
  delayed: number;
  failed: number;
  completed: number;
  maxConcurrency: number;
  utilization: number;
};

function statusColor(q: QueueStatus): string {
  if (q.failed > 0) return "bg-destructive";
  if (q.active > 0) return "bg-amber-500";
  return "bg-emerald-500";
}

export function WorkerStatusPanel() {
  const [queues, setQueues] = useState<QueueStatus[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const t = useTranslations("Health.workers");

  useEffect(() => {
    let alive = true;
    const tick = async () => {
      try {
        const res = await fetch("/api/health/queue-status", { cache: "no-store" });
        if (!res.ok) throw new Error(`${res.status}`);
        const payload = (await res.json()) as { queues: QueueStatus[] };
        if (alive) {
          setQueues(payload.queues);
          setError(null);
        }
      } catch (err) {
        if (alive) setError(err instanceof Error ? err.message : "fetch failed");
      }
    };
    tick();
    const id = setInterval(tick, POLL_INTERVAL_MS);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, []);

  if (!queues) {
    return (
      <div className="grid gap-3 sm:grid-cols-2">
        <Skeleton className="h-[120px]" />
        <Skeleton className="h-[120px]" />
      </div>
    );
  }

  if (error && queues.length === 0) {
    return (
      <Card className="px-4 py-8 text-center">
        <p className="text-muted-foreground text-[12px]">{t("noData")}</p>
      </Card>
    );
  }

  return (
    <div className="grid gap-3 sm:grid-cols-2">
      {queues.map((q) => (
        <Card key={q.name} className="grid gap-3 px-4 py-3">
          <div className="flex items-center gap-2">
            <span className={`size-2 rounded-full ${statusColor(q)}`} />
            <span className="text-foreground text-sm font-medium">
              {t(`queue.${q.name === "crawl" ? "crawl" : "fileIngest"}`)}
            </span>
          </div>

          <div className="grid grid-cols-3 gap-2">
            <MetricCell label={t("metrics.active")} value={`${q.active}/${q.maxConcurrency}`} />
            <MetricCell
              label={t("metrics.utilization")}
              value={`${Math.round(q.utilization * 100)}%`}
            />
            <MetricCell label={t("metrics.waiting")} value={String(q.waiting)} />
          </div>

          <div className="flex items-center gap-2">
            {q.delayed > 0 && (
              <Badge variant="secondary" className="text-[10px]">
                {t("metrics.delayed")}: {q.delayed}
              </Badge>
            )}
            {q.failed > 0 && (
              <Badge variant="destructive" className="text-[10px]">
                {t("metrics.failed")}: {q.failed}
              </Badge>
            )}
          </div>

          <div className="bg-muted h-1.5 overflow-hidden rounded-full">
            <div
              className="bg-brand h-full rounded-full transition-all duration-300"
              style={{ width: `${Math.min(q.utilization * 100, 100)}%` }}
            />
          </div>
        </Card>
      ))}
    </div>
  );
}

function MetricCell({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div className="text-muted-foreground text-[10px] tracking-wide uppercase">{label}</div>
      <div className="text-foreground text-base font-semibold">{value}</div>
    </div>
  );
}

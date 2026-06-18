"use client";

import { useTranslations } from "next-intl";
import { AlertTriangle, CircleCheck } from "lucide-react";

import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { SurfacedQueue } from "@/lib/queue/surfaced";

/**
 * Degraded-vs-healthy banner derived purely from the queue rows we already
 * load — failed jobs are the signal. No new infra; just a read over
 * `loadQueueHealth`. Chips name the queues that are failing.
 */
export function SystemStatusHero({ rows }: { rows: { name: SurfacedQueue; failed: number }[] }) {
  const t = useTranslations("SystemStatus.hero");
  const tQueue = useTranslations("SystemStatus.queueLabel");

  const failing = rows.filter((r) => r.failed > 0);
  const totalFailed = failing.reduce((sum, r) => sum + r.failed, 0);
  const degraded = failing.length > 0;

  return (
    <Card className="flex flex-col gap-5 px-5 py-5 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex items-start gap-4">
        <span
          className={cn(
            "flex size-11 shrink-0 items-center justify-center rounded-xl",
            degraded ? "bg-warning-muted text-warning" : "bg-success-muted text-success",
          )}
          aria-hidden
        >
          {degraded ? (
            <AlertTriangle className="size-5" strokeWidth={1.75} />
          ) : (
            <CircleCheck className="size-5" strokeWidth={1.75} />
          )}
        </span>
        <div className="grid gap-1">
          <h2 className="text-foreground text-lg font-semibold tracking-[-0.015em]">
            {degraded ? t("degradedTitle") : t("healthyTitle")}
          </h2>
          <p className="text-muted-foreground text-[13px]">
            {degraded ? t("degradedHint", { failed: totalFailed }) : t("healthyHint")}
          </p>
        </div>
      </div>

      {failing.length > 0 ? (
        <div className="flex flex-wrap gap-2">
          {failing.map((r) => (
            <span
              key={r.name}
              className="bg-destructive-muted text-destructive inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-medium"
            >
              <span className="bg-destructive size-1.5 rounded-full" aria-hidden />
              {t("chipFailed", { queue: tQueue(r.name) })}
            </span>
          ))}
        </div>
      ) : null}
    </Card>
  );
}

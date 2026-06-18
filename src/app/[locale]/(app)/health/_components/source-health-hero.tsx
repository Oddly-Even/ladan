"use client";

import { useTranslations } from "next-intl";
import { AlertTriangle, CircleCheck } from "lucide-react";

import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import { statusDotClass } from "@/app/[locale]/(app)/collections/[slug]/source-status-pill";
import type { SourceHealthCounts } from "@/lib/health/source-overview-types";
import type { SourceStatus } from "@/lib/sources/source-catalog-types";

/**
 * Severity-led header for Källhälsa: a single sentence on what needs the
 * operator's attention, plus the five count tiles (all / fresh / overdue /
 * failed / running). When nothing is wrong it flips to a calm "all fresh".
 */
const TILES: { key: keyof SourceHealthCounts; dot: SourceStatus | null }[] = [
  { key: "all", dot: null },
  { key: "fresh", dot: "indexed" },
  { key: "overdue", dot: "overdue" },
  { key: "failed", dot: "failed" },
  { key: "running", dot: "running" },
];

export function SourceHealthHero({ counts }: { counts: SourceHealthCounts }) {
  const t = useTranslations("Health");
  const attention = counts.failed + counts.overdue;
  const degraded = attention > 0;

  const summaryParts: string[] = [];
  if (counts.failed > 0) summaryParts.push(t("hero.summaryFailed", { count: counts.failed }));
  if (counts.overdue > 0) summaryParts.push(t("hero.summaryOverdue", { count: counts.overdue }));
  const summary = degraded ? summaryParts.join(" · ") : t("hero.allGoodHint");

  return (
    <Card className="flex flex-col gap-6 px-5 py-5 sm:flex-row sm:items-center sm:justify-between">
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
            {degraded ? t("hero.needsAttention", { count: attention }) : t("hero.allGood")}
          </h2>
          <p className="text-muted-foreground text-[13px]">{summary}</p>
        </div>
      </div>

      <div className="grid grid-cols-5 gap-2">
        {TILES.map(({ key, dot }) => (
          <div
            key={key}
            className="border-border bg-card grid min-w-[58px] gap-1 rounded-lg border px-3 py-2 text-center"
          >
            <div className="text-foreground inline-flex items-center justify-center gap-1.5 text-[18px] leading-6 font-semibold tracking-[-0.01em]">
              {dot ? (
                <span className={cn("size-1.5 rounded-full", statusDotClass(dot))} aria-hidden />
              ) : null}
              {counts[key]}
            </div>
            <div className="text-muted-foreground text-[10.5px] tracking-wide uppercase">
              {t(`counts.${key}`)}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}

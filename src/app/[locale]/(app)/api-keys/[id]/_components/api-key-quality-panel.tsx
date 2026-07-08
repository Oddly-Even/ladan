import { getFormatter, getTranslations } from "next-intl/server";
import { FlaskConical, Lightbulb } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/utils";
import type { GapClusterRow } from "@/lib/analytics/gap-clusters";
import type { EvalRunStatus } from "@/lib/eval/types";
import type { RunCost } from "@/lib/eval/store";

export type QualityEvalRun = {
  id: string;
  setId: string;
  setName: string;
  status: EvalRunStatus;
  createdAt: Date;
  /** True when the run compared two arms (A/B). */
  compared: boolean;
  cost: RunCost | null;
};

const STATUS_CLASS: Record<EvalRunStatus, string> = {
  queued: "text-muted-foreground",
  running: "text-brand",
  completed: "text-success",
  failed: "text-warning",
  cancelled: "text-muted-foreground",
};

/**
 * The delivery quality tab: open knowledge gaps inside the grant's collection
 * ceiling (mined from weak-answer query signals) and the eval runs that
 * exercised this grant as an arm. Read-only — remediation lives on /insights,
 * run detail on /evaluations.
 */
export async function ApiKeyQualityPanel({
  gaps,
  runs,
  unrestricted,
}: {
  gaps: GapClusterRow[];
  runs: QualityEvalRun[];
  /** True when the grant has no collection ceiling (gaps cover the whole instance). */
  unrestricted: boolean;
}) {
  const [t, fmt] = await Promise.all([getTranslations("ApiKeys.quality"), getFormatter()]);
  const now = new Date();

  return (
    <div className="mt-5 grid gap-4">
      <Card className="grid gap-3 px-4 py-4">
        <div className="grid gap-0.5">
          <span className="flex items-center gap-1.5 text-sm font-medium">
            <Lightbulb className="text-muted-foreground size-3.5" strokeWidth={1.75} />
            {t("gapsTitle")}
          </span>
          <p className="text-muted-foreground text-[12px]">
            {unrestricted ? t("gapsSubtitleUnrestricted") : t("gapsSubtitle")}
          </p>
        </div>
        {gaps.length === 0 ? (
          <p className="text-muted-foreground text-[12px]">{t("gapsEmpty")}</p>
        ) : (
          <ul className="divide-border-subtle grid divide-y">
            {gaps.map((gap) => (
              <li key={gap.id} className="grid gap-0.5 py-2 first:pt-0 last:pb-0">
                <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <Link
                    href="/insights"
                    className="text-foreground hover:text-brand text-[13px] font-medium underline-offset-4 hover:underline"
                  >
                    {gap.themeLabel}
                  </Link>
                  <span className="text-muted-foreground text-[11.5px]">
                    {t("queryCount", { count: gap.queryCount })}
                    {" · "}
                    {t("lastSeen", { when: fmt.relativeTime(gap.lastSeen, now) })}
                  </span>
                </span>
                {gap.collectionName ? (
                  <span className="text-muted-foreground text-[11.5px]">{gap.collectionName}</span>
                ) : null}
              </li>
            ))}
          </ul>
        )}
        <Link
          href="/insights"
          className="text-foreground hover:text-brand w-fit text-[12px] font-medium underline-offset-4 hover:underline"
        >
          {t("gapsLink")}
        </Link>
      </Card>

      <Card className="grid gap-3 px-4 py-4">
        <div className="grid gap-0.5">
          <span className="flex items-center gap-1.5 text-sm font-medium">
            <FlaskConical className="text-muted-foreground size-3.5" strokeWidth={1.75} />
            {t("evalsTitle")}
          </span>
          <p className="text-muted-foreground text-[12px]">{t("evalsSubtitle")}</p>
        </div>
        {runs.length === 0 ? (
          <p className="text-muted-foreground text-[12px]">{t("evalsEmpty")}</p>
        ) : (
          <ul className="divide-border-subtle grid divide-y">
            {runs.map((run) => (
              <li
                key={run.id}
                className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-2 first:pt-0 last:pb-0"
              >
                <Link
                  href={`/evaluations/${run.setId}/runs/${run.id}`}
                  className="text-foreground hover:text-brand text-[13px] font-medium underline-offset-4 hover:underline"
                >
                  {run.setName}
                </Link>
                <Badge
                  variant="outline"
                  className={cn("h-4 px-1.5 text-[10px]", STATUS_CLASS[run.status])}
                >
                  {t(`status.${run.status}`)}
                </Badge>
                {run.compared ? (
                  <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                    A/B
                  </Badge>
                ) : null}
                <span className="text-muted-foreground text-[11.5px]">
                  {fmt.relativeTime(run.createdAt, now)}
                  {run.cost
                    ? ` · ${fmt.number(run.cost.costTotal, {
                        style: "currency",
                        currency: run.cost.currency,
                      })}`
                    : null}
                </span>
              </li>
            ))}
          </ul>
        )}
        <Link
          href="/evaluations"
          className="text-foreground hover:text-brand w-fit text-[12px] font-medium underline-offset-4 hover:underline"
        >
          {t("evalsLink")}
        </Link>
      </Card>
    </div>
  );
}

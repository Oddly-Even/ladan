import { getFormatter, getTranslations } from "next-intl/server";
import { FlaskConical, Lightbulb } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import type { GapClusterRow } from "@/lib/analytics/gap-clusters";

export type CollectionEvalSet = { id: string; name: string; createdAt: Date };

/**
 * The kunskapsyta quality tab: open knowledge gaps mined from weak-answer
 * query signals against this collection, and the eval sets whose collection
 * snapshot includes it. Read-only — remediation lives on /insights, runs on
 * /evaluations.
 */
export async function CollectionQualityPanel({
  gaps,
  evalSets,
}: {
  gaps: GapClusterRow[];
  evalSets: CollectionEvalSet[];
}) {
  const [t, fmt] = await Promise.all([getTranslations("Collections.quality"), getFormatter()]);
  const now = new Date();

  return (
    <div className="grid gap-4">
      <Card className="grid gap-3 px-4 py-4">
        <div className="grid gap-0.5">
          <span className="flex items-center gap-1.5 text-sm font-medium">
            <Lightbulb className="text-muted-foreground size-3.5" strokeWidth={1.75} />
            {t("gapsTitle")}
          </span>
          <p className="text-muted-foreground text-[12px]">{t("gapsSubtitle")}</p>
        </div>
        {gaps.length === 0 ? (
          <p className="text-muted-foreground text-[12px]">{t("gapsEmpty")}</p>
        ) : (
          <ul className="divide-border-subtle grid divide-y">
            {gaps.map((gap) => (
              <li
                key={gap.id}
                className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-2 first:pt-0 last:pb-0"
              >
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
        {evalSets.length === 0 ? (
          <p className="text-muted-foreground text-[12px]">{t("evalsEmpty")}</p>
        ) : (
          <ul className="divide-border-subtle grid divide-y">
            {evalSets.map((set) => (
              <li
                key={set.id}
                className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5 py-2 first:pt-0 last:pb-0"
              >
                <Link
                  href={`/evaluations/${set.id}`}
                  className="text-foreground hover:text-brand text-[13px] font-medium underline-offset-4 hover:underline"
                >
                  {set.name}
                </Link>
                <span className="text-muted-foreground text-[11.5px]">
                  {fmt.relativeTime(set.createdAt, now)}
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

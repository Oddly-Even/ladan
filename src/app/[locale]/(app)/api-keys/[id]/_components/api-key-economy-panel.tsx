import { getFormatter, getTranslations } from "next-intl/server";
import { Coins } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { CostAmounts } from "@/components/cost-amounts";
import { FEATURE_GROUP_ORDER, featureForPhase, type FeatureGroup } from "@/lib/usage/features";
import type { CallPhase } from "@/lib/usage/types";
import type { GrantCostByCurrency, UsageSummary } from "@/lib/usage/summary";

type FeatureBucket = {
  feature: FeatureGroup;
  calls: number;
  amounts: GrantCostByCurrency;
};

/**
 * The delivery economy tab: trailing-30-day spend attributed to this grant,
 * folded from per-phase usage rows into the same operator-facing feature
 * buckets /costs uses (`featureForPhase`). Caps and deployment-wide totals
 * stay on /costs — this is the per-delivery slice.
 */
export async function ApiKeyEconomyPanel({
  totals,
  summary,
}: {
  totals: GrantCostByCurrency;
  summary: UsageSummary;
}) {
  const [t, tCosts, fmt] = await Promise.all([
    getTranslations("ApiKeys.economy"),
    getTranslations("Costs"),
    getFormatter(),
  ]);

  const byFeature = new Map<FeatureGroup, { calls: number; byCurrency: Map<string, number> }>();
  let otherCalls = 0;
  for (const row of summary.rows) {
    const feature = featureForPhase(row.phase as CallPhase);
    if (feature === null) {
      // Unclassified phase — mirror featureUsageCostSummary's "other" bucket
      // instead of silently dropping the calls.
      otherCalls += row.calls;
      continue;
    }
    const bucket = byFeature.get(feature) ?? { calls: 0, byCurrency: new Map() };
    bucket.calls += row.calls;
    if (row.currency && row.costTotal) {
      bucket.byCurrency.set(
        row.currency,
        (bucket.byCurrency.get(row.currency) ?? 0) + Number(row.costTotal),
      );
    }
    byFeature.set(feature, bucket);
  }
  const buckets: FeatureBucket[] = FEATURE_GROUP_ORDER.flatMap((feature) => {
    const bucket = byFeature.get(feature);
    if (!bucket) return [];
    return [
      {
        feature,
        calls: bucket.calls,
        amounts: [...bucket.byCurrency.entries()]
          .map(([currency, costTotal]) => ({ currency, costTotal }))
          .sort((a, b) => b.costTotal - a.costTotal),
      },
    ];
  });

  return (
    <Card className="mt-5 grid gap-3 px-4 py-4">
      <div className="grid gap-0.5">
        <span className="flex items-center gap-1.5 text-sm font-medium">
          <Coins className="text-muted-foreground size-3.5" strokeWidth={1.75} />
          {t("title")}
        </span>
        <p className="text-muted-foreground text-[12px]">{t("subtitle")}</p>
      </div>

      {buckets.length === 0 ? (
        <p className="text-muted-foreground text-[12px]">{t("empty")}</p>
      ) : (
        <>
          <div className="flex items-baseline gap-2">
            <span className="text-muted-foreground text-[12px]">{t("total")}</span>
            <span className="font-mono text-sm font-medium">
              {totals.length > 0 ? (
                <CostAmounts amounts={totals} formatter={fmt} inline />
              ) : (
                t("noPricedCost")
              )}
            </span>
          </div>
          <table className="w-full text-[12.5px]">
            <thead>
              <tr className="text-muted-foreground border-border-subtle border-b text-left text-[11px] tracking-wide uppercase">
                <th className="py-1.5 pr-3 font-medium">{t("colFeature")}</th>
                <th className="py-1.5 pr-3 text-right font-medium">{t("colCalls")}</th>
                <th className="py-1.5 text-right font-medium">{t("colCost")}</th>
              </tr>
            </thead>
            <tbody>
              {buckets.map((bucket) => (
                <tr key={bucket.feature} className="border-border-subtle border-b last:border-0">
                  <td className="py-1.5 pr-3">{tCosts(`feature.${bucket.feature}`)}</td>
                  <td className="py-1.5 pr-3 text-right font-mono">{fmt.number(bucket.calls)}</td>
                  <td className="py-1.5 text-right font-mono">
                    {bucket.amounts.length > 0 ? (
                      <CostAmounts amounts={bucket.amounts} formatter={fmt} inline />
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                </tr>
              ))}
              {otherCalls > 0 ? (
                <tr className="text-muted-foreground">
                  <td className="py-1.5 pr-3">{t("other")}</td>
                  <td className="py-1.5 pr-3 text-right font-mono">{fmt.number(otherCalls)}</td>
                  <td className="py-1.5 text-right font-mono">—</td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </>
      )}

      <Link
        href="/costs"
        className="text-foreground hover:text-brand w-fit text-[12px] font-medium underline-offset-4 hover:underline"
      >
        {t("capsLink")}
      </Link>
    </Card>
  );
}

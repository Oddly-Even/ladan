import { getFormatter, getTranslations } from "next-intl/server";
import { Sparkles } from "lucide-react";

import { cn } from "@/lib/utils";
import { FeatureIcon } from "@/components/model-kind-icon";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { formatCost } from "@/lib/format";
import { CostAmounts } from "@/components/cost-amounts";
import {
  FEATURE_GROUP_ORDER,
  FEATURE_KEYS,
  type FeatureGroup,
  type FeatureKey,
} from "@/lib/usage/features";
import { featureKeyForScope, type CapStatus } from "@/lib/usage/cost-caps";
import type { FeatureCostSummary } from "@/lib/usage/summary";
import type { FeatureSettingStatus } from "@/lib/usage/feature-settings";
import { CostCapEditButton } from "./cost-cap-dialog";
import { FeatureToggle } from "./feature-toggle";

/**
 * "Cost by feature (last 30 days)" on /usage: spend grouped by the internal
 * feature that incurred it, with a capex (indexing) vs opex split header. The
 * four optional features (operator-assist / insights / groundedness /
 * playground) carry an on/off toggle + an optional spend cap, so an operator
 * can act directly on a hotspot. Core indexing / retrieval / evaluations are
 * always-on (no toggle).
 */
export async function FeatureSection({
  summary,
  caps,
  settings,
  canManage,
}: {
  summary: FeatureCostSummary;
  caps: CapStatus[];
  settings: FeatureSettingStatus[];
  canManage: boolean;
}) {
  const [t, format] = await Promise.all([getTranslations("Costs"), getFormatter()]);

  const settingFor = new Map(settings.map((s) => [s.feature, s.enabled]));
  const prefillCurrency = summary.totalsByCurrency[0]?.currency ?? caps[0]?.currency ?? "SEK";

  function spendFor(feature: FeatureGroup): Array<{ currency: string; costTotal: number }> {
    return summary.buckets
      .filter((b) => b.feature === feature)
      .map((b) => ({ currency: b.currency, costTotal: b.costTotal }))
      .sort((a, b) => b.costTotal - a.costTotal);
  }

  const isCappable = (feature: FeatureGroup): boolean =>
    (FEATURE_KEYS as string[]).includes(feature);

  return (
    <Card className="overflow-hidden">
      <div className="text-muted-foreground flex items-center justify-between gap-2 border-b px-4 py-2 text-[11px] tracking-wide uppercase">
        <span className="flex items-center gap-1.5">
          <Sparkles className="size-3.5" strokeWidth={1.5} />
          {t("featureHeading")}
        </span>
        <span className="flex items-center gap-3 normal-case">
          <span className="text-muted-foreground flex items-baseline gap-1">
            {t("capex")}:
            <CostAmounts
              amounts={summary.capexByCurrency}
              formatter={format}
              inline
              className="text-foreground"
            />
          </span>
          <span className="text-muted-foreground flex items-baseline gap-1">
            {t("opex")}:
            <CostAmounts
              amounts={summary.opexByCurrency}
              formatter={format}
              inline
              className="text-foreground"
            />
          </span>
        </span>
      </div>
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="pl-4">{t("colFeature")}</TableHead>
            <TableHead className="text-right">{t("colSpendPeriod")}</TableHead>
            <TableHead className="text-right">{t("colCap")}</TableHead>
            <TableHead className="w-[22%]">{t("colUsed")}</TableHead>
            {canManage ? (
              <TableHead className="pr-4 text-right">{t("colEnabled")}</TableHead>
            ) : null}
          </TableRow>
        </TableHeader>
        <TableBody>
          {FEATURE_GROUP_ORDER.map((feature) => {
            const spend = spendFor(feature);
            const cappable = isCappable(feature);
            const cap = cappable
              ? (caps.find((c) => featureKeyForScope(c.scope) === feature) ?? null)
              : null;
            const enabled = cappable ? (settingFor.get(feature as FeatureKey) ?? true) : true;
            const tone = !cap ? "ok" : cap.ratio >= 1 ? "danger" : cap.ratio >= 0.8 ? "warn" : "ok";
            return (
              <TableRow key={feature} className={cappable && !enabled ? "opacity-55" : undefined}>
                <TableCell className="py-2 pl-4">
                  <span className="flex items-center gap-1.5 text-[13px] font-medium">
                    <FeatureIcon
                      feature={feature}
                      className="text-muted-foreground size-3.5"
                      strokeWidth={1.5}
                    />
                    <Tooltip>
                      <TooltipTrigger
                        render={
                          <span className="decoration-muted-foreground/40 cursor-help underline decoration-dotted underline-offset-2">
                            {t(`feature.${feature}`)}
                          </span>
                        }
                      />
                      <TooltipContent side="top" align="start">
                        {t(`feature.desc.${feature}`)}
                      </TooltipContent>
                    </Tooltip>
                    {cappable && !enabled ? (
                      <Badge variant="outline" className="text-[10px] uppercase">
                        {t("featureOff")}
                      </Badge>
                    ) : null}
                  </span>
                </TableCell>
                <TableCell className="py-2 text-right font-mono text-[12px] tabular-nums">
                  <CostAmounts amounts={spend} formatter={format} align="end" />
                </TableCell>
                <TableCell className="text-muted-foreground py-2 text-right font-mono text-[12px] tabular-nums">
                  {cappable ? (
                    cap ? (
                      <span className="inline-flex items-center gap-1.5">
                        {!cap.enabled ? (
                          <Badge variant="outline" className="text-[10px] uppercase">
                            {t("disabled")}
                          </Badge>
                        ) : null}
                        {formatCost(cap.amount, cap.currency, format)}
                      </span>
                    ) : (
                      t("noCap")
                    )
                  ) : (
                    "—"
                  )}
                </TableCell>
                <TableCell className="py-2">
                  {cap ? (
                    <div className="flex items-center gap-2">
                      <div className="bg-muted h-1.5 min-w-12 flex-1 overflow-hidden rounded-full">
                        <div
                          className={cn(
                            "h-full",
                            tone === "danger"
                              ? "bg-destructive"
                              : tone === "warn"
                                ? "bg-warning"
                                : "bg-brand",
                          )}
                          style={{ width: `${Math.min(100, cap.ratio * 100).toFixed(1)}%` }}
                        />
                      </div>
                      <span
                        className={cn(
                          "shrink-0 text-[12px] tabular-nums",
                          tone === "danger"
                            ? "text-destructive"
                            : tone === "warn"
                              ? "text-warning"
                              : "text-muted-foreground",
                        )}
                      >
                        {format.number(cap.ratio, { style: "percent", maximumFractionDigits: 0 })}
                      </span>
                    </div>
                  ) : (
                    <span className="text-muted-foreground text-[12px]">—</span>
                  )}
                </TableCell>
                {canManage ? (
                  <TableCell className="py-2 pr-4">
                    {cappable ? (
                      <div className="flex items-center justify-end gap-2">
                        <CostCapEditButton
                          scope={`feature:${feature}` as CapStatus["scope"]}
                          cap={
                            cap
                              ? { amount: cap.amount, currency: cap.currency, enabled: cap.enabled }
                              : null
                          }
                          defaultCurrency={cap?.currency ?? spend[0]?.currency ?? prefillCurrency}
                          compact
                        />
                        <FeatureToggle
                          feature={feature as (typeof FEATURE_KEYS)[number]}
                          enabled={enabled}
                        />
                      </div>
                    ) : (
                      <span className="text-muted-foreground block text-right text-[12px]">
                        {t("alwaysOn")}
                      </span>
                    )}
                  </TableCell>
                ) : null}
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
      <div className="text-muted-foreground border-t px-4 py-2 text-[12px]">
        {t("featureCapNote")}
        {summary.unpricedCalls > 0 || summary.otherCalls > 0
          ? ` ${t("unpriced", { count: summary.unpricedCalls + summary.otherCalls })}`
          : null}
      </div>
    </Card>
  );
}

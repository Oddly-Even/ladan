import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { Activity, ArrowDownRight, ArrowUpRight, Coins, Database, Info } from "lucide-react";

import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { FeatureIcon } from "@/components/model-kind-icon";
import { authorize, requireCan } from "@/lib/auth/authz";
import { listCapStatuses } from "@/lib/usage/cost-caps";
import {
  featureUsageCostSummary,
  totalCostComparison,
  totalUsageCostSummary,
  type FeatureCostSummary,
} from "@/lib/usage/summary";
import {
  browseablePeriods,
  comparisonBounds,
  parseCostPeriod,
  periodBounds,
  REPORTING_TIME_ZONE,
  ROLLING_30,
  serializeCostPeriod,
  type CostPeriod,
} from "@/lib/usage/period";
import { listFeatureSettings } from "@/lib/usage/feature-settings";
import { formatCost } from "@/lib/format";
import { cn } from "@/lib/utils";
import { CostSection } from "../usage/_components/cost-section";
import { FeatureSection } from "../usage/_components/feature-section";
import { GrantSection } from "../usage/_components/grant-section";
import { CostPeriodToggle } from "./_components/cost-period-toggle";

export const dynamic = "force-dynamic";
export const revalidate = 30;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Costs.page");
  return { title: t("metaTitle") };
}

export default async function CostsPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string | string[] }>;
}) {
  await requireCan("read", "Usage");

  const rawPeriod = (await searchParams).period;
  const period = parseCostPeriod(Array.isArray(rawPeriod) ? rawPeriod[0] : rawPeriod);

  const [
    t,
    format,
    auth,
    caps,
    periodSummary,
    rollingSummary,
    featureSummary,
    comparison,
    featureSettings,
  ] = await Promise.all([
    getTranslations("Costs"),
    getFormatter(),
    authorize(),
    listCapStatuses(),
    totalUsageCostSummary(period),
    // The cap table is always rolling-30-day so it lines up with the caps.
    totalUsageCostSummary(ROLLING_30),
    featureUsageCostSummary(period),
    totalCostComparison(period),
    listFeatureSettings(),
  ]);
  const canManageUsage = auth.ability.can("manage", "Usage");

  const joinCosts = (amounts: Array<{ currency: string; costTotal: number }>): string =>
    amounts.length === 0
      ? "—"
      : amounts.map((a) => formatCost(a.costTotal, a.currency, format)).join(" · ");

  // The month name ("Juni 2026") or the rolling label — shown on the headline
  // tile and in the period switch so the operator always sees which window.
  const labelForPeriod = (p: CostPeriod): string => {
    if (p.kind === "rolling") return t("period.rolling");
    const name = format.dateTime(periodBounds(p).since, {
      month: "long",
      year: "numeric",
      timeZone: REPORTING_TIME_ZONE,
    });
    return name.charAt(0).toUpperCase() + name.slice(1);
  };
  const periodOptions = browseablePeriods().map((p) => ({
    value: serializeCostPeriod(p),
    label: labelForPeriod(p),
    rolling: p.kind === "rolling",
  }));

  const top = topFeature(featureSummary);
  // Dominant-currency delta for the headline tile (currencies are never summed).
  const topDelta = comparison[0] ?? null;
  const deltaNode =
    topDelta && topDelta.deltaPct !== null ? (
      <span
        className={cn(
          "inline-flex items-center gap-1 text-[11px] tabular-nums",
          topDelta.deltaPct >= 0 ? "text-warning" : "text-success",
        )}
      >
        {topDelta.deltaPct >= 0 ? (
          <ArrowUpRight className="size-3" strokeWidth={2} aria-hidden />
        ) : (
          <ArrowDownRight className="size-3" strokeWidth={2} aria-hidden />
        )}
        {t("comparison.delta", {
          pct: format.number(topDelta.deltaPct, {
            style: "percent",
            signDisplay: "exceptZero",
            maximumFractionDigits: 0,
          }),
          prev:
            period.kind === "month"
              ? format.dateTime(comparisonBounds(period).since, {
                  month: "long",
                  timeZone: REPORTING_TIME_ZONE,
                })
              : t("comparison.prev30d"),
          amount: formatCost(topDelta.previous, topDelta.currency, format),
        })}
      </span>
    ) : null;

  return (
    <div>
      <PageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        action={
          <CostPeriodToggle
            value={serializeCostPeriod(period)}
            label={t("period.label")}
            options={periodOptions}
          />
        }
      />

      <section className="mb-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiTile
          icon={<Coins className="size-4" strokeWidth={1.5} />}
          label={labelForPeriod(period)}
          value={joinCosts(periodSummary.totalsByCurrency)}
          footer={deltaNode}
        />
        <KpiTile
          icon={<Database className="size-4" strokeWidth={1.5} />}
          label={t("capex")}
          value={joinCosts(featureSummary.capexByCurrency)}
          hint={t("kpi.capexHint")}
        />
        <KpiTile
          icon={<Activity className="size-4" strokeWidth={1.5} />}
          label={t("opex")}
          value={joinCosts(featureSummary.opexByCurrency)}
          hint={t("kpi.opexHint")}
        />
        <KpiTile
          icon={
            top ? (
              <FeatureIcon feature={top.feature} className="size-4" strokeWidth={1.5} />
            ) : (
              <Coins className="size-4" strokeWidth={1.5} />
            )
          }
          label={t("kpi.topFeature")}
          value={top ? t(`feature.${top.feature}`) : "—"}
          hint={top ? formatCost(top.costTotal, top.currency, format) : undefined}
        />
      </section>

      <div className="text-muted-foreground mb-6 flex items-start gap-2 text-[12px] leading-relaxed">
        <Info className="mt-0.5 size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
        <p>
          {period.kind === "month" ? t("windowNote.spendMonth") : t("windowNote.spendRolling")}{" "}
          {t("windowNote.caps")} {t("windowNote.sources")}
        </p>
      </div>

      <section className="mb-8">
        <CostSection caps={caps} summary={rollingSummary} canManage={canManageUsage} />
      </section>

      <section className="mb-8">
        <FeatureSection
          summary={featureSummary}
          caps={caps}
          settings={featureSettings}
          canManage={canManageUsage}
        />
      </section>

      <section className="mb-8">
        <GrantSection period={period} />
      </section>
    </div>
  );
}

/**
 * The single biggest feature bucket by spend. Currencies are not summed, so this
 * is a best-effort headline hint (the largest single (feature, currency) bucket).
 */
function topFeature(summary: FeatureCostSummary): {
  feature: FeatureCostSummary["buckets"][number]["feature"];
  costTotal: number;
  currency: string;
} | null {
  let best: FeatureCostSummary["buckets"][number] | null = null;
  for (const b of summary.buckets) {
    if (!best || b.costTotal > best.costTotal) best = b;
  }
  return best
    ? { feature: best.feature, costTotal: best.costTotal, currency: best.currency }
    : null;
}

function KpiTile({
  icon,
  label,
  value,
  hint,
  footer,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint?: string;
  footer?: React.ReactNode;
}) {
  return (
    <Card className="grid content-start gap-1 px-4 py-3">
      <div className="text-muted-foreground flex items-center gap-1.5 text-[11px] tracking-wide uppercase">
        {icon}
        <span>{label}</span>
      </div>
      <div className="text-foreground text-[20px] leading-7 font-semibold tracking-[-0.015em]">
        {value}
      </div>
      {footer ? <div>{footer}</div> : null}
      {hint ? <div className="text-muted-foreground text-[11px]">{hint}</div> : null}
    </Card>
  );
}

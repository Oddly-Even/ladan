import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Calendar,
  Database,
  Info,
  Share2,
} from "lucide-react";

import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { FeatureIcon } from "@/components/model-kind-icon";
import { authorize, requireCan } from "@/lib/auth/authz";
import { listCapStatuses } from "@/lib/usage/cost-caps";
import {
  accessCostData,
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
import { CostAmounts } from "@/components/cost-amounts";
import { cn } from "@/lib/utils";
import { CostSection } from "../usage/_components/cost-section";
import { FeatureSection } from "../usage/_components/feature-section";
import { GrantSection } from "../usage/_components/grant-section";
import { KpiCell, KpiGrid, KPI_VALUE_CLASS } from "../_components/kpi-grid";
import { CostPeriodStepper } from "./_components/cost-period-stepper";
import { CostExportButton } from "./_components/cost-export-button";
import { buildCostCsv } from "./_components/build-cost-csv";

export const dynamic = "force-dynamic";
export const revalidate = 30;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Costs.page");
  return { title: t("metaTitle") };
}

export default async function CostsPage({
  searchParams,
}: {
  searchParams: Promise<{ period?: string | string[]; service?: string | string[] }>;
}) {
  await requireCan("read", "Usage");

  const params = await searchParams;
  const rawPeriod = params.period;
  const period = parseCostPeriod(Array.isArray(rawPeriod) ? rawPeriod[0] : rawPeriod);
  // `?service=<slug>` — the shared evidence-filter convention; scopes the
  // access table to one service's channels.
  const rawService = Array.isArray(params.service) ? params.service[0] : params.service;
  const serviceSlug = rawService?.trim() || undefined;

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
    access,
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
    accessCostData(),
  ]);
  const canManageUsage = auth.ability.can("manage", "Usage");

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
  // Months only — the stepper steps through calendar months (current first).
  const monthOptions = browseablePeriods()
    .filter((p) => p.kind === "month")
    .map((p) => ({ value: serializeCostPeriod(p), label: labelForPeriod(p) }));
  const periodLabel = labelForPeriod(period);

  const top = topFeature(featureSummary);

  // Dominant-currency delta for the headline tile (currencies are never summed).
  const topDelta = comparison[0] ?? null;
  const deltaNode =
    topDelta && topDelta.deltaPct !== null ? (
      <span
        className={cn(
          "inline-flex items-center gap-1 text-[12px] tabular-nums",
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

  // Caps with a warn flag that have reached the 80% band — surfaced in-app.
  const warnCaps = caps.filter((c) => c.warnAt80 && (c.warning || c.exceeded));
  const anyExceeded = warnCaps.some((c) => c.exceeded);

  const csv = buildCostCsv({
    t,
    periodLabel,
    rolling: rollingSummary,
    feature: featureSummary,
    caps,
    settings: featureSettings,
    access,
  });
  const csvFilename = `kostnader-${serializeCostPeriod(period).replace(":", "-")}.csv`;

  return (
    <div>
      <PageHeader
        title={t("page.title")}
        subtitle={t("page.subtitle")}
        action={
          <div className="flex items-center gap-2">
            <CostPeriodStepper
              value={serializeCostPeriod(period)}
              options={monthOptions}
              prevLabel={t("period.prevMonth")}
              nextLabel={t("period.nextMonth")}
            />
            <CostExportButton csv={csv} filename={csvFilename} label={t("exportCsv")} />
          </div>
        }
      />

      <KpiGrid className="mb-6">
        <KpiCell
          icon={<Calendar className="size-4" strokeWidth={1.5} />}
          label={labelForPeriod(period)}
          value={
            <CostAmounts
              amounts={periodSummary.totalsByCurrency}
              formatter={format}
              size="kpi"
              primaryClassName={KPI_VALUE_CLASS}
            />
          }
          sub={period.kind === "month" ? t("kpi.totalHint") : t("kpi.totalHintRolling")}
          footer={deltaNode}
        />
        <KpiCell
          icon={<Database className="size-4" strokeWidth={1.5} />}
          label={t("capex")}
          value={
            <CostAmounts
              amounts={featureSummary.capexByCurrency}
              formatter={format}
              size="kpi"
              primaryClassName={KPI_VALUE_CLASS}
            />
          }
          sub={t("kpi.capexHint")}
        />
        <KpiCell
          icon={<Activity className="size-4" strokeWidth={1.5} />}
          label={t("opex")}
          value={
            <CostAmounts
              amounts={featureSummary.opexByCurrency}
              formatter={format}
              size="kpi"
              primaryClassName={KPI_VALUE_CLASS}
            />
          }
          sub={t("kpi.opexHint")}
        />
        <KpiCell
          icon={
            top ? (
              <FeatureIcon feature={top.feature} className="size-4" strokeWidth={1.5} />
            ) : (
              <Share2 className="size-4" strokeWidth={1.5} />
            )
          }
          label={t("kpi.topFeature")}
          value={
            <span className="font-heading text-[26px] leading-[1.1] font-bold tracking-[-0.015em]">
              {top ? t(`feature.${top.feature}`) : "—"}
            </span>
          }
          sub={
            top
              ? t("kpi.topFeatureShare", {
                  amount: formatCost(top.costTotal, top.currency, format),
                  pct: format.number(top.share, { style: "percent", maximumFractionDigits: 0 }),
                })
              : undefined
          }
        />
      </KpiGrid>

      {warnCaps.length > 0 ? (
        <Callout tone={anyExceeded ? "danger" : "warning"} icon={<AlertTriangle />}>
          {t(anyExceeded ? "warnBanner.exceeded" : "warnBanner.warning", {
            scopes: warnCaps.map((c) => t(`scope.${c.scope}`)).join(", "),
          })}
        </Callout>
      ) : null}

      <Callout tone="brand" icon={<Info />}>
        {t.rich(period.kind === "month" ? "windowNote.spendMonth" : "windowNote.spendRolling", {
          b: (chunks) => <span className="text-foreground font-semibold">{chunks}</span>,
        })}{" "}
        {t.rich("windowNote.caps", {
          b: (chunks) => <span className="text-foreground font-semibold">{chunks}</span>,
        })}{" "}
        {t("windowNote.sources")}
      </Callout>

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

      <section className="mb-6">
        <GrantSection data={access} serviceSlug={serviceSlug} />
      </section>

      <Callout tone="brand" icon={<Info />}>
        {t.rich("calcNote", {
          b: (chunks) => <span className="text-foreground font-semibold">{chunks}</span>,
        })}
      </Callout>
    </div>
  );
}

/**
 * The single biggest feature bucket by spend, with its share of capex+opex in
 * the same currency. Currencies are not summed, so this is a best-effort
 * headline (the largest single (feature, currency) bucket).
 */
function topFeature(summary: FeatureCostSummary): {
  feature: FeatureCostSummary["buckets"][number]["feature"];
  costTotal: number;
  currency: string;
  share: number;
} | null {
  let best: FeatureCostSummary["buckets"][number] | null = null;
  for (const b of summary.buckets) {
    if (!best || b.costTotal > best.costTotal) best = b;
  }
  if (!best) return null;
  const capex = summary.capexByCurrency.find((a) => a.currency === best!.currency)?.costTotal ?? 0;
  const opex = summary.opexByCurrency.find((a) => a.currency === best!.currency)?.costTotal ?? 0;
  const denom = capex + opex;
  return {
    feature: best.feature,
    costTotal: best.costTotal,
    currency: best.currency,
    share: denom > 0 ? best.costTotal / denom : 0,
  };
}

/** Falu-oxide (or status-toned) left-border callout — the /costs info + warning banners. */
function Callout({
  tone,
  icon,
  children,
}: {
  tone: "brand" | "warning" | "danger";
  icon: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Card
      className={cn(
        "mb-6 flex flex-row items-center gap-3 border-l-[3px] px-4 py-3.5",
        tone === "danger"
          ? "border-l-destructive"
          : tone === "warning"
            ? "border-l-warning"
            : "border-l-brand",
      )}
    >
      <span
        className={cn(
          "shrink-0 [&>svg]:size-4",
          tone === "danger"
            ? "text-destructive"
            : tone === "warning"
              ? "text-warning"
              : "text-brand",
        )}
        aria-hidden
      >
        {icon}
      </span>
      <p className="text-muted-foreground text-[12.5px] leading-relaxed">{children}</p>
    </Card>
  );
}

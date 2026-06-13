import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { Activity, Coins, Database } from "lucide-react";

import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { FeatureIcon } from "@/components/model-kind-icon";
import { authorize, requireCan } from "@/lib/auth/authz";
import { listCapStatuses } from "@/lib/usage/cost-caps";
import {
  featureUsageCostSummary,
  totalUsageCostSummary,
  type FeatureCostSummary,
} from "@/lib/usage/summary";
import { listFeatureSettings } from "@/lib/usage/feature-settings";
import { formatCost } from "@/lib/format";
import { CostSection } from "../usage/_components/cost-section";
import { FeatureSection } from "../usage/_components/feature-section";
import { GrantSection } from "../usage/_components/grant-section";

export const dynamic = "force-dynamic";
export const revalidate = 30;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Costs.page");
  return { title: t("metaTitle") };
}

export default async function CostsPage() {
  await requireCan("read", "Usage");

  const [t, format, auth, caps, costSummary, featureSummary, featureSettings] = await Promise.all([
    getTranslations("Costs"),
    getFormatter(),
    authorize(),
    listCapStatuses(),
    totalUsageCostSummary(),
    featureUsageCostSummary(),
    listFeatureSettings(),
  ]);
  const canManageUsage = auth.ability.can("manage", "Usage");

  const joinCosts = (amounts: Array<{ currency: string; costTotal: number }>): string =>
    amounts.length === 0
      ? "—"
      : amounts.map((a) => formatCost(a.costTotal, a.currency, format)).join(" · ");

  const top = topFeature(featureSummary);

  return (
    <div>
      <PageHeader title={t("page.title")} subtitle={t("page.subtitle")} />

      <section className="mb-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <KpiTile
          icon={<Coins className="size-4" strokeWidth={1.5} />}
          label={t("kpi.total")}
          value={joinCosts(costSummary.totalsByCurrency)}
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

      <section className="mb-8">
        <CostSection caps={caps} summary={costSummary} canManage={canManageUsage} />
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
        <GrantSection />
      </section>
    </div>
  );
}

/**
 * The single biggest feature bucket by spend. Currencies are not summed, so this
 * is a best-effort headline hint (the largest single (feature, currency) bucket).
 */
function topFeature(
  summary: FeatureCostSummary,
): {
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
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
  hint?: string;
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
      {hint ? <div className="text-muted-foreground text-[11px]">{hint}</div> : null}
    </Card>
  );
}

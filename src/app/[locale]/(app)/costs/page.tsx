import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/ui/page-header";
import { authorize, requireCan } from "@/lib/auth/authz";
import { listCapStatuses } from "@/lib/usage/cost-caps";
import { featureUsageCostSummary, totalUsageCostSummary } from "@/lib/usage/summary";
import { listFeatureSettings } from "@/lib/usage/feature-settings";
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

  const [t, auth, caps, costSummary, featureSummary, featureSettings] = await Promise.all([
    getTranslations("Costs"),
    authorize(),
    listCapStatuses(),
    totalUsageCostSummary(),
    featureUsageCostSummary(),
    listFeatureSettings(),
  ]);
  const canManageUsage = auth.ability.can("manage", "Usage");

  return (
    <div>
      <PageHeader title={t("page.title")} subtitle={t("page.subtitle")} />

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

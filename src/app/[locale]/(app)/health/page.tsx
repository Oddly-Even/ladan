import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/ui/page-header";
import { loadSourceHealthOverview } from "@/lib/health/source-overview";
import { listCollections } from "@/lib/providers/collections";
import { mapServicesByCollectionIds, type ServiceRef } from "@/lib/services/relations";
import { SourceHealthHero } from "./_components/source-health-hero";
import { AttentionList } from "./_components/attention-list";
import { AllSourcesTable } from "./_components/all-sources-table";

export const dynamic = "force-dynamic";
export const revalidate = 30;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Health.page");
  return { title: t("metaTitle") };
}

export default async function HealthPage() {
  const [t, tNav, overview, collections] = await Promise.all([
    getTranslations("Health"),
    getTranslations("Sidebar"),
    loadSourceHealthOverview(),
    listCollections(),
  ]);

  // Affected services per collection SLUG (health entries carry slugs) — the
  // attention list shows whose answers a broken source degrades.
  const servicesById = await mapServicesByCollectionIds(collections.map((c) => c.id));
  const servicesBySlug: Record<string, ServiceRef[]> = {};
  for (const c of collections) {
    const refs = servicesById.get(c.id);
    if (refs && refs.length > 0) servicesBySlug[c.slug] = refs;
  }

  return (
    <div>
      <PageHeader
        backHref="/sources"
        backLabel={tNav("nav.sources")}
        title={t("page.title")}
        subtitle={t("page.subtitle")}
      />

      <div className="grid gap-8">
        <SourceHealthHero counts={overview.counts} />
        {overview.attention.length > 0 ? (
          <AttentionList
            entries={overview.attention}
            total={overview.counts.all}
            servicesBySlug={servicesBySlug}
          />
        ) : null}
        <AllSourcesTable entries={overview.all} />
      </div>
    </div>
  );
}

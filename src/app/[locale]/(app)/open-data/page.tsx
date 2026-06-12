import type { Metadata } from "next";
import { getFormatter, getTranslations } from "next-intl/server";
import { Landmark } from "lucide-react";

import { requireCan } from "@/lib/auth/authz";
import { listAllCrawlSources } from "@/lib/sources/crawl-sources";
import { listAllDataSources } from "@/lib/data-sources/data-sources";
import { listCatalogEntries } from "@/lib/source-catalog";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { DatasetSourceCard } from "@/app/[locale]/(app)/collections/[slug]/dataset-source-card";
import { OpenDataCatalog, type GalleryEntry } from "./_components/open-data-catalog";
import { InstalledCrawlCard } from "./_components/installed-crawl-card";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OpenData");
  return { title: t("metaTitle") };
}

export default async function OpenDataPage() {
  await requireCan("read", "Source");
  const [crawlSources, dataSources, collections, t, format] = await Promise.all([
    listAllCrawlSources(),
    listAllDataSources(),
    listCollectionsWithStats(),
    getTranslations("OpenData"),
    getFormatter(),
  ]);

  const availableCollections = collections
    .filter((c) => !c.externallyManaged)
    .map((c) => ({ slug: c.slug, name: c.name }));

  // Installed sets. Identity per kind: datasets by `kind="dataset"`,
  // e-services by `crawlType`, catalog crawls/feeds by their provenance tag.
  const datasetSources = dataSources.filter((s) => s.kind === "dataset");
  const eserviceSources = crawlSources.filter((s) => s.crawlType === "open_eplatform");
  const catalogCrawlSources = crawlSources
    .map((s) => {
      const tag = s.tags.find((tg) => tg.key.startsWith("catalog:"));
      return tag
        ? { source: s, entryId: tag.key.slice("catalog:".length), label: tag.label }
        : null;
    })
    .filter((s): s is NonNullable<typeof s> => s !== null);

  // Per-entry installed count for the gallery badges.
  const installedCounts: Record<string, number> = {};
  for (const { entryId } of catalogCrawlSources) {
    installedCounts[entryId] = (installedCounts[entryId] ?? 0) + 1;
  }
  for (const ds of datasetSources) {
    if (ds.catalogEntryId) {
      installedCounts[ds.catalogEntryId] = (installedCounts[ds.catalogEntryId] ?? 0) + 1;
    }
  }

  const galleryEntries: GalleryEntry[] = listCatalogEntries().map((e) => ({
    id: e.id,
    kind: e.kind,
    provider: e.provider,
    label: e.label,
    description: e.description,
    sectors: [...e.sectors],
  }));

  const installedCount =
    datasetSources.length + eserviceSources.length + catalogCrawlSources.length;

  return (
    <div>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      <section className="mt-8 grid gap-3">
        <h2 className="text-base font-medium tracking-[-0.01em]">
          {t("installed.heading", { count: format.number(installedCount) })}
        </h2>
        {installedCount === 0 ? (
          <Card>
            <CardContent>
              <EmptyState
                size="sm"
                icon={<Landmark className="size-4" strokeWidth={1.5} />}
                title={t("installed.emptyTitle")}
                description={t("installed.emptyDescription")}
              />
            </CardContent>
          </Card>
        ) : (
          <div className="grid gap-2">
            {catalogCrawlSources.map(({ source, label }) => (
              <InstalledCrawlCard
                key={source.id}
                sourceId={source.id}
                label={label}
                url={source.url}
                crawlType={source.crawlType}
                paused={source.paused}
                collections={source.collections.map((c) => ({ slug: c.slug, name: c.name }))}
              />
            ))}
            {eserviceSources.map((source) => (
              <InstalledCrawlCard
                key={source.id}
                sourceId={source.id}
                label={source.collections[0]?.name ?? source.url}
                url={source.url}
                crawlType={source.crawlType}
                paused={source.paused}
                collections={source.collections.map((c) => ({ slug: c.slug, name: c.name }))}
              />
            ))}
            {datasetSources.map((source) => (
              <DatasetSourceCard
                key={source.id}
                collectionSlug={source.collectionSlug}
                source={{
                  id: source.id,
                  name: source.name,
                  paused: source.paused,
                  nextRefreshAt: source.nextRefreshAt?.toISOString() ?? null,
                }}
              />
            ))}
          </div>
        )}
      </section>

      <section className="mt-10 grid gap-3">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("gallery.heading")}</h2>
        <p className="text-muted-foreground -mt-2 text-[13px]">{t("gallery.subtitle")}</p>
        <OpenDataCatalog
          entries={galleryEntries}
          installedCounts={installedCounts}
          eserviceCount={eserviceSources.length}
          collections={availableCollections}
        />
      </section>
    </div>
  );
}

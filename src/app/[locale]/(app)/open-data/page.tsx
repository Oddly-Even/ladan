import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { currentDomainScope, requireCan } from "@/lib/auth/authz";
import { listAllCrawlSources } from "@/lib/sources/crawl-sources";
import { listAllDataSources } from "@/lib/data-sources/data-sources";
import { CATALOG_SECTORS, listCatalogEntries, type CatalogSector } from "@/lib/source-catalog";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { PageHeader } from "@/components/ui/page-header";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import {
  OpenDataCatalog,
  type GalleryEntry,
  type InstalledItem,
} from "./_components/open-data-catalog";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OpenData");
  return { title: t("metaTitle") };
}

export default async function OpenDataPage({ searchParams }: { searchParams: SearchParams }) {
  await requireCan("read", "Source");
  const params = await searchParams;
  const scope = await currentDomainScope();
  const [crawlSources, dataSources, collections, t, tCommon] = await Promise.all([
    listAllCrawlSources(scope),
    listAllDataSources(scope),
    listCollectionsWithStats(scope),
    getTranslations("OpenData"),
    getTranslations("Common"),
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

  // Installed sources nest under their catalog entry in the gallery. Dataset
  // sources without catalog provenance (added from a collection page) are
  // managed there — this page only shows what the catalog installed.
  const installedByEntry: Record<string, InstalledItem[]> = {};
  const addInstalled = (entryId: string, item: InstalledItem) => {
    (installedByEntry[entryId] ??= []).push(item);
  };
  for (const { source, entryId, label } of catalogCrawlSources) {
    addInstalled(entryId, {
      type: "crawl",
      id: source.id,
      label,
      url: source.url,
      paused: source.paused,
      collection: source.collections[0]
        ? { slug: source.collections[0].slug, name: source.collections[0].name }
        : null,
    });
  }
  for (const source of eserviceSources) {
    addInstalled("eservices", {
      type: "crawl",
      id: source.id,
      label: source.collections[0]?.name ?? source.url,
      url: source.url,
      paused: source.paused,
      collection: source.collections[0]
        ? { slug: source.collections[0].slug, name: source.collections[0].name }
        : null,
    });
  }
  for (const ds of datasetSources) {
    if (ds.catalogEntryId) {
      addInstalled(ds.catalogEntryId, {
        type: "dataset",
        id: ds.id,
        name: ds.name,
        paused: ds.paused,
        nextRefreshAt: ds.nextRefreshAt?.toISOString() ?? null,
        refreshIntervalMinutes: ds.refreshIntervalMinutes,
        collectionSlug: ds.collectionSlug,
      });
    }
  }

  // The e-service flow is one card folded in as a regular gallery entry so
  // sector/search filtering treats the whole catalog uniformly.
  const allEntries: GalleryEntry[] = [
    {
      id: "dataportal",
      kind: "dataportal",
      provider: t("gallery.dataportal.provider"),
      label: t("gallery.dataportal.label"),
      description: t("gallery.dataportal.description"),
      sectors: ["nationell", "kommun"],
    },
    {
      id: "eservices",
      kind: "eservice",
      provider: t("gallery.eservices.provider"),
      label: t("gallery.eservices.label"),
      description: t("gallery.eservices.description"),
      sectors: ["kommun"],
    },
    ...listCatalogEntries().map((e) => ({
      id: e.id,
      kind: e.kind,
      provider: e.provider,
      label: e.label,
      description: e.description,
      sectors: [...e.sectors],
      ...(e.kind === "dataset" ? { providerId: e.providerId } : {}),
    })),
  ];

  const query = firstParam(params.q);
  const sectorParam = firstParam(params.sector);
  const sector = (CATALOG_SECTORS as readonly string[]).includes(sectorParam)
    ? (sectorParam as CatalogSector)
    : null;
  const normalizedQuery = query.trim().toLowerCase();
  const entries = allEntries.filter(
    (e) =>
      (sector === null || e.sectors.includes(sector)) &&
      (!normalizedQuery ||
        `${e.label} ${e.description} ${e.provider}`.toLowerCase().includes(normalizedQuery)),
  );

  return (
    <div>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />

      <section className="mt-8 grid gap-3">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("gallery.heading")}</h2>
        <p className="text-muted-foreground -mt-2 text-[13px]">{t("gallery.subtitle")}</p>
        <div>
          <ListFilterControls
            query={query}
            searchLabel={t("gallery.filters.searchLabel")}
            searchPlaceholder={t("gallery.filters.searchPlaceholder")}
            resetLabel={t("gallery.filters.reset")}
            emptyLabel={tCommon("noMatches")}
            facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
            resultSummary={t("gallery.filters.results", {
              count: entries.length,
              total: allEntries.length,
            })}
            filters={[
              {
                name: "sector",
                label: t("gallery.filters.sectorLabel"),
                value: sector ?? "all",
                options: [
                  { value: "all", label: t("gallery.filters.allSectors") },
                  ...CATALOG_SECTORS.map((s) => ({ value: s, label: t(`gallery.sector.${s}`) })),
                ],
              },
            ]}
          />
          <OpenDataCatalog
            entries={entries}
            installed={installedByEntry}
            collections={availableCollections}
          />
        </div>
      </section>
    </div>
  );
}

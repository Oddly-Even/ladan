import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { listAllCrawlSources } from "@/lib/sources/crawl-sources";
import {
  deriveDatasetStatus,
  loadCrawlSourceStatuses,
  loadDataSourceLastIndexed,
} from "@/lib/sources/source-status";
import { listAllDataSources } from "@/lib/data-sources/data-sources";
import { CATALOG_SECTORS, type CatalogSector } from "@/lib/source-catalog";
import { listCatalogEntries } from "@/lib/source-catalog/store";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { loadSourceViewCounts } from "@/lib/sources/view-counts";
import { PageHeader } from "@/components/ui/page-header";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { SourceViewSwitcher } from "@/app/[locale]/(app)/_components/source-view-switcher";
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
  const [crawlSources, dataSources, collections, viewCounts, catalogEntries, t, tCommon] =
    await Promise.all([
      listAllCrawlSources(),
      listAllDataSources(),
      listCollectionsWithStats(),
      loadSourceViewCounts(),
      listCatalogEntries(),
      getTranslations("OpenData"),
      getTranslations("Common"),
    ]);

  const availableCollections = collections
    .filter((c) => !c.externallyManaged)
    .map((c) => ({ slug: c.slug, name: c.name }));

  // Source pickers link here with ?collection=<slug>&next=<path> so an install
  // targets the caller's space and the done-step can hand the operator back.
  const collectionParam = firstParam(params.collection);
  const defaultCollectionSlug = availableCollections.some((c) => c.slug === collectionParam)
    ? collectionParam
    : undefined;
  const nextParam = firstParam(params.next);
  const returnTo = nextParam.startsWith("/") && !nextParam.startsWith("//") ? nextParam : undefined;

  // Installed sets. Identity per kind: datasets by `kind="dataset"`,
  // e-services by `crawlType`, catalog crawls/feeds by their provenance tag.
  const datasetSources = dataSources.filter((s) => s.kind === "dataset" && s.catalogEntryId);
  const eserviceSources = crawlSources.filter((s) => s.crawlType === "open_eplatform");
  const catalogCrawlSources = crawlSources
    .map((s) => {
      const tag = s.tags.find((tg) => tg.key.startsWith("catalog:"));
      return tag
        ? { source: s, entryId: tag.key.slice("catalog:".length), label: tag.label }
        : null;
    })
    .filter((s): s is NonNullable<typeof s> => s !== null);

  // Per-source trust/freshness status for the panel — batched once across every
  // installed source so the gallery stays a fixed number of queries regardless
  // of how many sources are installed.
  const installedCrawlSources = [...catalogCrawlSources.map((c) => c.source), ...eserviceSources];
  const [crawlStatuses, datasetLastIndexed] = await Promise.all([
    loadCrawlSourceStatuses(
      installedCrawlSources.map((s) => ({
        id: s.id,
        refreshIntervalMinutes: s.refreshIntervalMinutes,
        nextRefreshAt: s.nextRefreshAt,
        autoRefresh: s.autoRefresh,
        paused: s.paused,
      })),
    ),
    loadDataSourceLastIndexed(datasetSources.map((d) => d.id)),
  ]);

  // Display tags drop the internal `catalog:` provenance tag — only topic tags
  // (e.g. "Bygglov") belong on the card.
  const displayTags = (tags: { key: string; label: string }[]) =>
    tags.filter((t) => !t.key.startsWith("catalog:")).map((t) => ({ key: t.key, label: t.label }));

  const crawlItem = (
    source: (typeof installedCrawlSources)[number],
    label: string,
  ): InstalledItem => {
    const status = crawlStatuses.get(source.id);
    return {
      type: "crawl",
      id: source.id,
      label,
      url: source.url,
      paused: source.paused,
      tags: displayTags(source.tags),
      collection: source.collections[0]
        ? { slug: source.collections[0].slug, name: source.collections[0].name }
        : null,
      documentCount: status?.documentCount ?? 0,
      lastIndexedAt: status?.lastIndexedAt ?? null,
      status: status?.status ?? { kind: "never-run", staleDays: null, progressPercent: null },
      autoRefresh: source.autoRefresh,
      nextRefreshAt: source.nextRefreshAt.toISOString(),
      refreshIntervalMinutes: source.refreshIntervalMinutes,
    };
  };

  // Installed sources nest under their catalog entry in the gallery. Dataset
  // sources without catalog provenance (added from a collection page) are
  // managed there — this page only shows what the catalog installed.
  const installedByEntry: Record<string, InstalledItem[]> = {};
  const addInstalled = (entryId: string, item: InstalledItem) => {
    (installedByEntry[entryId] ??= []).push(item);
  };
  for (const { source, entryId, label } of catalogCrawlSources) {
    addInstalled(entryId, crawlItem(source, label));
  }
  for (const source of eserviceSources) {
    addInstalled("eservices", crawlItem(source, source.collections[0]?.name ?? source.url));
  }
  for (const ds of datasetSources) {
    if (!ds.catalogEntryId) continue;
    const lastIndexedAt = datasetLastIndexed.get(ds.id) ?? null;
    addInstalled(ds.catalogEntryId, {
      type: "dataset",
      id: ds.id,
      name: ds.name,
      paused: ds.paused,
      collectionSlug: ds.collectionSlug,
      tags: [],
      documentCount: ds.readyDocumentCount,
      lastIndexedAt,
      status: deriveDatasetStatus({ paused: ds.paused, lastIndexedAt }),
      autoRefresh: true,
      nextRefreshAt: ds.nextRefreshAt?.toISOString() ?? null,
      refreshIntervalMinutes: ds.refreshIntervalMinutes,
    });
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
    ...catalogEntries.map((e) => ({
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

      <SourceViewSwitcher active="dataset" counts={viewCounts} />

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
            defaultCollectionSlug={defaultCollectionSlug}
            returnTo={returnTo}
          />
        </div>
      </section>
    </div>
  );
}

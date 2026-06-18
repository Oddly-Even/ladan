import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Link } from "@/i18n/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { PII_KINDS, type PiiKind } from "@/lib/pii/kinds";
import type { PiiFilter } from "@/lib/pii/list";
import { HealthBadge } from "@/components/health-badge";
import { RunStatusPill } from "@/app/[locale]/(app)/_components/run-status-pill";
import { computeSourceHealth } from "@/lib/health/source-health";
import {
  collectionsForSourcePages,
  countPagesForSource,
  linkedFilesForSource,
  listEmbeddingModelsForSource,
  listPagesForSource,
  loadCrawlSource,
  sourceStats,
} from "@/lib/sources/crawl-sources";
import { lastRunStatusByUrl, listRunsForSource } from "@/lib/sources/crawl-runs";
import { listCollections } from "@/lib/providers/collections";
import { listEmbeddingModelOptions } from "@/lib/providers/embedding-models";
import { SourceStatsTiles } from "./_components/source-stats";
import { LinkToCollectionDialog } from "./_components/link-to-collection-dialog";
import { SourceSettings } from "./_components/source-settings";
import { TechSchemaTiles } from "./_components/tech-schema-tiles";
import { AbortedRunBanner } from "./_components/aborted-run-banner";
import { SourceDetailTabs } from "./_components/source-detail-tabs";
import { parseSourceDetailTab } from "./_components/source-detail-tabs-meta";
import { DcatSyncCard } from "./_components/dcat-sync-card";
import { IndexedPagesTable } from "./_components/indexed-pages-table";
import { SourceRunActions, TriggerRunSection } from "./_components/trigger-run-button";
import { RunPollProvider } from "./_components/run-poll-context";
import { LiveRunProgress } from "./_components/live-run-progress";
import { SourceKindBadge } from "../_components/source-kind-badge";

export const dynamic = "force-dynamic";

const PAGES_PER_PAGE = 50;

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Sources.detail");
  return { title: t("metaTitle") };
}

export default async function SourceDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ sourceId: string }>;
  searchParams: Promise<{
    files?: string;
    from?: string;
    page?: string;
    pii?: string;
    tab?: string;
  }>;
}) {
  const { sourceId } = await params;
  const { files, from, page: pageParam, pii, tab } = await searchParams;
  const initialTab = parseSourceDetailTab(tab);

  const source = await loadCrawlSource(sourceId);
  if (!source) notFound();

  const showFilePagesOnly = files === "1";
  // `?pii=1`/`?pii=any` filters to any personal data; `?pii=<kind>` narrows
  // to one detected kind.
  const piiParam: PiiFilter | undefined =
    pii === "1" || pii === "any"
      ? "any"
      : (PII_KINDS as readonly string[]).includes(pii ?? "")
        ? (pii as PiiKind)
        : undefined;
  const pageNum = Math.max(parseInt(pageParam ?? "1", 10) || 1, 1);
  const offset = (pageNum - 1) * PAGES_PER_PAGE;

  const [
    stats,
    runs,
    pages,
    indexedPagesTotal,
    piiPagesTotal,
    embeddingModels,
    linkedFiles,
    pageStatuses,
    allCollections,
    modelOptions,
    t,
    tSidebar,
    format,
  ] = await Promise.all([
    sourceStats(sourceId),
    listRunsForSource(sourceId),
    listPagesForSource(sourceId, {
      limit: PAGES_PER_PAGE,
      offset,
      withLinkedFiles: showFilePagesOnly,
      pii: piiParam,
    }),
    countPagesForSource(sourceId, {
      withLinkedFiles: showFilePagesOnly,
      pii: piiParam,
    }),
    countPagesForSource(sourceId, { pii: "any" }),
    listEmbeddingModelsForSource(sourceId),
    linkedFilesForSource(sourceId),
    lastRunStatusByUrl(sourceId),
    listCollections(),
    listEmbeddingModelOptions(),
    getTranslations("Sources.detail"),
    getTranslations("Sidebar.nav"),
    getFormatter(),
  ]);

  // Per-URL collection membership for the visible page batch — powers the
  // "Kunskapsytor" column. Cheap: scoped to the URLs actually on screen.
  const collectionsByUrl = Object.fromEntries(
    await collectionsForSourcePages(
      sourceId,
      pages.map((p) => p.url),
    ),
  );

  // Collections this source is NOT yet a member of — the candidates for the
  // "Koppla till kunskapsyta" dialog. An empty list disables the trigger.
  const linkableCollections = allCollections
    .filter((c) => !source.collections.some((l) => l.id === c.id))
    .map((c) => ({ slug: c.slug, name: c.name }));

  // Health badge: derive last-terminal + in-flight from the already-loaded
  // run history so we don't pay extra round-trips.
  const lastTerminalRun =
    runs.find(
      (r) => r.status === "completed" || r.status === "failed" || r.status === "cancelled",
    ) ?? null;
  const inflightRun = runs.find((r) => r.status === "queued" || r.status === "running") ?? null;
  const headerRun = inflightRun ?? lastTerminalRun;
  const health = computeSourceHealth({
    source: {
      refreshIntervalMinutes: source.refreshIntervalMinutes,
      nextRefreshAt: source.nextRefreshAt,
      autoRefresh: source.autoRefresh,
      paused: source.paused,
    },
    lastRun: lastTerminalRun,
    runningRun: inflightRun,
    p95DurationMs: null,
  });

  // Back-link: only honor `?from=<slug>` when it actually matches one of
  // this source's linked Collections. Otherwise default to the global
  // Sources index — a source can belong to multiple Collections, so
  // picking one arbitrarily is misleading. The collection chips below
  // expose every link.
  const fromCollection = from ? source.collections.find((c) => c.slug === from) : undefined;
  const backHref = fromCollection ? `/collections/${fromCollection.slug}` : "/crawls";
  const backLabel = fromCollection?.name ?? tSidebar("crawls");
  // Every consumer here is a filter/clear link inside the "Indexerade sidor"
  // tab, so keep the user on that tab across navigation.
  function pageHref(params: Record<string, string | undefined>): string {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries({ ...params, tab: "pages" })) {
      if (v !== undefined && v !== "") qs.set(k, v);
    }
    const query = qs.toString();
    return query ? `/crawls/${sourceId}?${query}` : `/crawls/${sourceId}`;
  }
  const clearFileFilterHref = pageHref({ from, pii: piiParam });
  // One href per personal-data filter value (any kind + each specific kind),
  // preserving the other params; clicking the active one clears the filter.
  const piiOptions = (["any", ...PII_KINDS] as PiiFilter[]).map((value) => ({
    value,
    href: pageHref({
      from,
      files: showFilePagesOnly ? "1" : undefined,
      pii: piiParam === value ? undefined : value,
    }),
  }));
  const piiClearHref = pageHref({ from, files: showFilePagesOnly ? "1" : undefined });
  // For mutating actions (cadence/url/etc) the audit log + revalidate need
  // a collection scope. Use the explicit `from` slug when present, else
  // any linked collection. If the source has zero links the settings card
  // disables itself via collectionSlug=null.
  const actionCollectionSlug = fromCollection?.slug ?? source.collections[0]?.slug ?? null;

  return (
    <RunPollProvider sourceId={sourceId}>
      <PageHeader
        backHref={backHref}
        backLabel={backLabel}
        title={source.url}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <SourceKindBadge crawlType={source.crawlType} />
            {health.kind !== "ok" || !headerRun ? (
              <HealthBadge kind={health.kind} reason={health.reason} />
            ) : (
              <RunStatusPill
                status={headerRun.status}
                terminationReason={headerRun.terminationReason}
              />
            )}
          </span>
        }
        action={
          <SourceRunActions
            key={`${source.paused ? "paused" : "active"}:${inflightRun?.id ?? "idle"}`}
            collectionSlug={actionCollectionSlug}
            sourceId={sourceId}
            paused={source.paused}
            activeRunId={inflightRun?.id ?? null}
          />
        }
      />

      <LiveRunProgress />

      <AbortedRunBanner
        run={lastTerminalRun}
        collectionSlug={actionCollectionSlug}
        sourceId={sourceId}
        crawlDelaySeconds={source.robotsState?.crawlDelaySeconds ?? null}
        requestDelaySeconds={source.requestDelaySeconds}
      />

      <SourceStatsTiles
        stats={stats}
        collectionsCount={source.collections.length}
        crawlType={source.crawlType}
      />

      <SourceDetailTabs
        initialTab={initialTab}
        pagesCount={format.number(stats.totalPagesIndexed)}
        overview={
          <div className="grid gap-6">
            <section className="grid gap-3">
              <h2 className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
                {t("linkedCollections")}
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                {source.collections.map((c) => (
                  <Badge
                    key={c.id}
                    variant="outline"
                    render={<Link href={`/collections/${c.slug}`} />}
                  >
                    {c.name}
                  </Badge>
                ))}
                <LinkToCollectionDialog
                  sourceId={sourceId}
                  collections={linkableCollections}
                  embeddingModels={modelOptions.models}
                  defaultEmbeddingModelId={modelOptions.defaultId}
                />
              </div>
            </section>

            {source.crawlType === "dcat" ? <DcatSyncCard state={source.dcatState} /> : null}

            <TechSchemaTiles
              sourceId={sourceId}
              stats={stats}
              robots={source.robotsState}
              showRobots={source.crawlType !== "open_eplatform" && source.crawlType !== "dcat"}
              configuredDelaySeconds={source.requestDelaySeconds}
              embeddingModels={embeddingModels}
              refreshIntervalMinutes={source.refreshIntervalMinutes}
              autoRefresh={source.autoRefresh}
              nextRefreshAt={source.nextRefreshAt}
              paused={source.paused}
              crawlType={source.crawlType}
              crawlScope={source.crawlScope}
              depth={source.depth}
              excludeUrlPatterns={source.excludeUrlPatterns}
              indexLinkedFiles={source.indexLinkedFiles}
              indexLinkedDatasets={source.indexLinkedDatasets}
              skippedByRobotsLastRun={lastTerminalRun?.skippedByRobots ?? null}
              datasetsSkippedLastRun={lastTerminalRun?.datasetsSkipped ?? null}
            />

            <TriggerRunSection sourceId={sourceId} />
          </div>
        }
        pages={
          <IndexedPagesTable
            sourceId={sourceId}
            crawlType={source.crawlType}
            pages={pages}
            total={indexedPagesTotal}
            page={pageNum}
            pageSize={PAGES_PER_PAGE}
            paginationHrefBase={`/crawls/${sourceId}`}
            paginationExtraParams={{
              files: showFilePagesOnly ? "1" : undefined,
              pii: piiParam,
              from,
              tab: "pages",
            }}
            fileFilter={
              showFilePagesOnly ? { active: true, clearHref: clearFileFilterHref } : undefined
            }
            piiFilter={{
              active: piiParam ?? null,
              total: piiPagesTotal,
              options: piiOptions,
              clearHref: piiClearHref,
            }}
            linkedFiles={Object.fromEntries(
              Array.from(linkedFiles.entries()).map(([k, v]) => [
                k,
                v.map((f) => ({ ...f, fetchedAt: new Date(f.fetchedAt).toISOString() })),
              ]),
            )}
            pageStatuses={Object.fromEntries(pageStatuses)}
            collectionsByUrl={collectionsByUrl}
          />
        }
        settings={
          <SourceSettings
            sourceId={sourceId}
            collectionSlug={actionCollectionSlug}
            initial={{
              url: source.url,
              crawlType: source.crawlType,
              depth: source.depth,
              crawlScope: source.crawlScope,
              refreshIntervalMinutes: source.refreshIntervalMinutes,
              autoRefresh: source.autoRefresh,
              httpAuthUser: source.httpAuthUser,
              indexLinkedFiles: source.indexLinkedFiles,
              indexLinkedDatasets: source.indexLinkedDatasets,
              excludeUrlPatterns: source.excludeUrlPatterns,
              maxRequestsPerMinute: source.maxRequestsPerMinute,
              requestDelaySeconds: source.requestDelaySeconds,
            }}
          />
        }
      />
    </RunPollProvider>
  );
}

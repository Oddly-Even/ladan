import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { Globe, Link2 } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";
import { PageHeader } from "@/components/ui/page-header";
import { PII_KINDS, type PiiKind } from "@/lib/pii/kinds";
import type { PiiFilter } from "@/lib/pii/list";
import {
  collectionsForSourcePages,
  countPagesForSource,
  linkedFilesForSource,
  listEmbeddingModelsForSource,
  listPagesForSource,
  loadCrawlSource,
  rootPageTitleForSource,
  sourceStats,
} from "@/lib/sources/crawl-sources";
import { lastRunStatusByUrl, listRunsForSource } from "@/lib/sources/crawl-runs";
import { listCollections } from "@/lib/providers/collections";
import { listEmbeddingModelOptions } from "@/lib/providers/embedding-models";
import { SourceStatsTiles } from "./_components/source-stats";
import { LinkToCollectionDialog } from "./_components/link-to-collection-dialog";
import { CollectionChip } from "./_components/collection-chip";
import { SourceClassificationEditor } from "@/components/sources/source-classification";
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
import { listResourceTagsById } from "@/lib/resource-tags";
import { loadCreators } from "@/lib/audit/creators";
import { getSession } from "@/lib/auth/session";
import { CreatedByMeta } from "@/components/ui/created-by";
import { ResourceTagBadges } from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { ResourceTagEditor } from "@/app/[locale]/(app)/_components/resource-tag-editor";
import { collectAffectedServices, mapServicesByCollectionIds } from "@/lib/services/relations";
import { ServiceChips } from "@/app/[locale]/(app)/_components/service-refs";

export const dynamic = "force-dynamic";

/** "regler-om-byggande" → "Regler om byggande"; falls back to the host. */
function humanizeSourceUrl(url: string): string {
  try {
    const u = new URL(url);
    const seg = u.pathname.split("/").filter(Boolean).pop();
    if (!seg) return u.hostname.replace(/^www\./, "");
    const words = decodeURIComponent(seg)
      .replace(/\.[a-z0-9]+$/i, "")
      .replace(/[-_]+/g, " ")
      .trim();
    return words ? words.charAt(0).toUpperCase() + words.slice(1) : u.hostname;
  } catch {
    return url;
  }
}

function hostnameOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return null;
  }
}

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

  const sourceTags = await listResourceTagsById("crawl_source", sourceId);
  const sourceContentTags = sourceTags
    .filter((tg) => tg.kind === "user" && tg.scope === "content")
    .map((tg) => ({ key: tg.key, label: tg.label }));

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
    rootTitle,
    servicesByCollection,
    t,
    tIndex,
    tKind,
    tClass,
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
    rootPageTitleForSource(sourceId, source.url),
    mapServicesByCollectionIds(source.collections.map((collection) => collection.id)),
    getTranslations("Sources.detail"),
    // The back target is /crawls, so its label is that page's own title.
    getTranslations("Sources.index"),
    getTranslations("Sources.crawlKind"),
    getTranslations("Classification"),
    getFormatter(),
  ]);
  const affectedServices = collectAffectedServices(
    servicesByCollection,
    source.collections.map((collection) => collection.id),
  );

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

  // Derive last-terminal + in-flight from the already-loaded run history so we
  // don't pay extra round-trips. The aborted banner + the "Senaste körning"
  // stat tile carry the run status now, so the header no longer badges it.
  const lastTerminalRun =
    runs.find(
      (r) => r.status === "completed" || r.status === "failed" || r.status === "cancelled",
    ) ?? null;
  const inflightRun = runs.find((r) => r.status === "queued" || r.status === "running") ?? null;

  // The crawl source has no name of its own — title with the start page's
  // title, falling back to a humanized URL. Eyebrow = kind · host.
  const displayTitle = rootTitle ?? humanizeSourceUrl(source.url);
  const sourceHost = hostnameOf(source.url);

  // Back-link: only honor `?from=<slug>` when it actually matches one of
  // this source's linked Collections. Otherwise default to the global
  // Sources index — a source can belong to multiple Collections, so
  // picking one arbitrarily is misleading. The collection chips below
  // expose every link.
  const fromCollection = from ? source.collections.find((c) => c.slug === from) : undefined;
  const backHref = fromCollection ? `/collections/${fromCollection.slug}` : "/crawls";
  const backLabel = fromCollection?.name ?? tIndex("title");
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

  // Classification is a property of the whole source; every space-link shares
  // one value (the setter fans out). Pick any link that has a data_source to
  // anchor the single source-level editor.
  const classificationLink = source.collections.find((c) => c.dataSourceId) ?? null;

  const session = await getSession();
  const createdBy = (await loadCreators("crawl_source", [sourceId])).get(sourceId) ?? null;

  return (
    <RunPollProvider sourceId={sourceId}>
      <PageHeader
        backHref={backHref}
        backLabel={backLabel}
        eyebrow={
          <>
            <Globe className="size-3.5" aria-hidden />
            <span>
              {tKind(source.crawlType)}
              {sourceHost ? ` · ${sourceHost}` : ""}
            </span>
          </>
        }
        title={displayTitle}
        subtitle={
          <span className="grid gap-2">
            <a
              href={source.url}
              target="_blank"
              rel="noopener noreferrer"
              className="hover:text-foreground inline-flex max-w-full items-center gap-1.5 font-mono text-[13px] transition-colors"
              title={source.url}
            >
              <Link2 className="size-3.5 shrink-0" aria-hidden />
              <span className="truncate">{source.url}</span>
            </a>
            <span className="flex flex-wrap items-center gap-2">
              <ResourceTagBadges tags={sourceTags} />
              <ResourceTagEditor
                target={{ kind: "crawl_source", id: sourceId }}
                aiSuggest={{ type: "crawl_source", resourceId: sourceId }}
                initialTags={sourceContentTags}
              />
            </span>
            <CreatedByMeta
              createdAtIso={new Date(source.createdAt).toISOString()}
              createdBy={createdBy}
              createdByIsSelf={
                !!createdBy && createdBy.kind === "operator" && createdBy.ref === session?.userId
              }
            />
            <ServiceChips services={affectedServices} anchor="knowledge" max={4} />
          </span>
        }
        action={
          <SourceRunActions
            key={`${source.paused ? "paused" : "active"}:${inflightRun?.id ?? "idle"}`}
            collectionSlug={actionCollectionSlug}
            sourceId={sourceId}
            paused={source.paused}
            activeRunId={inflightRun?.id ?? null}
            services={affectedServices}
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
            {classificationLink?.dataSourceId ? (
              <section className="grid gap-3">
                <h2 className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
                  {tClass("title")}
                </h2>
                <SourceClassificationEditor
                  sourceId={classificationLink.dataSourceId}
                  collectionSlug={classificationLink.slug}
                  authorityTier={classificationLink.authorityTier}
                  sensitivity={classificationLink.sensitivity}
                />
              </section>
            ) : null}
            <section className="grid gap-3">
              <h2 className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
                {t("linkedCollections")}
              </h2>
              <div className="flex flex-wrap items-center gap-2">
                {source.collections.map((c) => (
                  <CollectionChip
                    key={c.id}
                    sourceId={sourceId}
                    collection={{ slug: c.slug, name: c.name }}
                    isLast={source.collections.length === 1}
                    services={servicesByCollection.get(c.id) ?? []}
                  />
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

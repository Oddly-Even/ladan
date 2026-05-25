import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { HealthBadge } from "@/components/health-badge";
import { computeSourceHealth } from "@/lib/health/source-health";
import {
  linkedFilesForSource,
  listEmbeddingModelsForSource,
  listPagesForSource,
  loadCrawlSource,
  sourceStats,
} from "@/lib/sources/crawl-sources";
import { listRunsForSource, runPageCountsForRuns } from "@/lib/sources/crawl-runs";
import { SourceStatsTiles } from "./_components/source-stats";
import { SourceSettings } from "./_components/source-settings";
import { RunHistoryTable } from "./_components/run-history-table";
import { IndexedPagesTable } from "./_components/indexed-pages-table";

export const dynamic = "force-dynamic";

const PAGES_PER_PAGE = 50;

export default async function SourceDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ sourceId: string }>;
  searchParams: Promise<{ from?: string; page?: string }>;
}) {
  const { sourceId } = await params;
  const { from, page: pageParam } = await searchParams;

  const source = await loadCrawlSource(sourceId);
  if (!source) notFound();

  const pageNum = Math.max(parseInt(pageParam ?? "1", 10) || 1, 1);
  const offset = (pageNum - 1) * PAGES_PER_PAGE;

  const [stats, runs, pages, embeddingModels, linkedFiles, t, tSidebar, format] = await Promise.all(
    [
      sourceStats(sourceId),
      listRunsForSource(sourceId),
      listPagesForSource(sourceId, { limit: PAGES_PER_PAGE, offset }),
      listEmbeddingModelsForSource(sourceId),
      linkedFilesForSource(sourceId),
      getTranslations("Sources.detail"),
      getTranslations("Sidebar.nav"),
      getFormatter(),
    ],
  );

  const countsByRunId = await runPageCountsForRuns(runs.map((r) => r.id));
  const countsObj: Record<string, ReturnType<typeof countsByRunId.get>> = {};
  for (const [k, v] of countsByRunId.entries()) countsObj[k] = v;

  // Health badge: derive last-terminal + in-flight from the already-loaded
  // run history so we don't pay extra round-trips.
  const lastTerminalRun =
    runs.find((r) => r.status === "completed" || r.status === "failed") ?? null;
  const inflightRun = runs.find((r) => r.status === "queued" || r.status === "running") ?? null;
  const health = computeSourceHealth({
    source: {
      refreshIntervalMinutes: source.refreshIntervalMinutes,
      nextRefreshAt: source.nextRefreshAt,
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
  const backHref = fromCollection ? `/collections/${fromCollection.slug}` : "/sources";
  const backLabel = fromCollection?.name ?? tSidebar("sources");
  // For mutating actions (cadence/url/etc) the audit log + revalidate need
  // a collection scope. Use the explicit `from` slug when present, else
  // any linked collection. If the source has zero links the settings card
  // disables itself via collectionSlug=null.
  const actionCollectionSlug = fromCollection?.slug ?? source.collections[0]?.slug ?? null;

  return (
    <div>
      <PageHeader
        backHref={backHref}
        backLabel={backLabel}
        title={source.url}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <HealthBadge kind={health.kind} reason={health.reason} />
          </span>
        }
      />

      <SourceStatsTiles stats={stats} collectionsCount={source.collections.length} />

      <Card className="mb-6 px-4 py-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-muted-foreground text-[11px] tracking-wide uppercase">
            {t("embeddedWith")}
          </span>
          {embeddingModels.length === 0 ? (
            <span className="text-muted-foreground text-[12px]">{t("embeddedWithNone")}</span>
          ) : (
            embeddingModels.map((m) => (
              <Badge key={m.id} variant="outline" className="font-mono">
                {m.name}
                <span className="text-muted-foreground">
                  · {m.modelName} · {m.dim}d
                </span>
              </Badge>
            ))
          )}
        </div>
      </Card>

      <SourceSettings
        sourceId={sourceId}
        collectionSlug={actionCollectionSlug}
        initial={{
          url: source.url,
          crawlType: source.crawlType,
          depth: source.depth,
          refreshIntervalMinutes: source.refreshIntervalMinutes,
          httpAuthUser: source.httpAuthUser,
          indexLinkedFiles: source.indexLinkedFiles,
        }}
      />

      <section className="grid gap-3">
        <div className="flex items-baseline justify-between">
          <h2 className="text-base font-medium tracking-[-0.01em]">
            {t("indexedPagesTitle", { count: format.number(stats.totalPagesIndexed) })}
          </h2>
        </div>
        <IndexedPagesTable
          pages={pages}
          total={stats.totalPagesIndexed}
          page={pageNum}
          pageSize={PAGES_PER_PAGE}
          paginationHrefBase={`/sources/${sourceId}`}
          paginationExtraParams={{ from }}
          linkedFiles={Object.fromEntries(
            Array.from(linkedFiles.entries()).map(([k, v]) => [
              k,
              v.map((f) => ({ ...f, fetchedAt: f.fetchedAt.toISOString() })),
            ]),
          )}
        />
      </section>

      <section className="mt-8 grid gap-3">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("runHistoryTitle")}</h2>
        <RunHistoryTable
          runs={runs.slice(0, 5).map((r) => ({
            id: r.id,
            status: r.status,
            pagesCount: r.pagesCount,
            startedAt: r.startedAt,
            finishedAt: r.finishedAt,
            terminationReason: r.terminationReason,
            error: r.error,
            createdAt: r.createdAt,
          }))}
          countsByRunId={Object.fromEntries(countsByRunId)}
        />
      </section>
    </div>
  );
}

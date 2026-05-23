import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { listPagesForSource, loadCrawlSource, sourceStats } from "@/lib/sources/crawl-sources";
import { listRunsForSource, runPageCountsForRuns } from "@/lib/sources/crawl-runs";
import { SourceStatsTiles } from "./_components/source-stats";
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

  const [stats, runs, pages, t, tSidebar, format] = await Promise.all([
    sourceStats(sourceId),
    listRunsForSource(sourceId),
    listPagesForSource(sourceId, { limit: PAGES_PER_PAGE, offset }),
    getTranslations("Sources.detail"),
    getTranslations("Sidebar.nav"),
    getFormatter(),
  ]);

  const countsByRunId = await runPageCountsForRuns(runs.map((r) => r.id));
  const countsObj: Record<string, ReturnType<typeof countsByRunId.get>> = {};
  for (const [k, v] of countsByRunId.entries()) countsObj[k] = v;

  // Back-link: prefer the explicit `?from=<slug>` (operator clicked through a
  // specific Collection's source card); fall back to the first linked
  // Collection if it exists; otherwise route home.
  const backCollection =
    (from ? source.collections.find((c) => c.slug === from) : undefined) ?? source.collections[0];
  const backHref = backCollection ? `/collections/${backCollection.slug}` : "/";
  const backLabel = backCollection?.name ?? tSidebar("collections");

  return (
    <div>
      <PageHeader
        backHref={backHref}
        backLabel={backLabel}
        title={source.url}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge variant="outline">{source.crawlType}</Badge>
            <Badge variant="outline">{t("depthBadge", { depth: source.depth })}</Badge>
            {source.httpAuthUser ? (
              <Badge variant="outline">{t("basicAuthBadge", { user: source.httpAuthUser })}</Badge>
            ) : null}
            {source.collections.length > 1 ? (
              <span className="text-muted-foreground text-[12px]">
                {t("inCollections", { count: source.collections.length })}
              </span>
            ) : null}
          </span>
        }
      />

      <SourceStatsTiles stats={stats} />

      <section className="grid gap-3">
        <h2 className="text-base font-medium tracking-[-0.01em]">{t("runHistoryTitle")}</h2>
        <RunHistoryTable
          runs={runs.map((r) => ({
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

      <section className="mt-8 grid gap-3">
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
        />
      </section>
    </div>
  );
}

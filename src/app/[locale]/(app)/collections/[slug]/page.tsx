import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, crawlRun, embeddingModel } from "@/lib/db/schema";
import {
  listCrawlSourcesForCollection,
  sourceIdsWithEmbeddings,
} from "@/lib/sources/crawl-sources";
import { computeSourceHealth } from "@/lib/health/source-health";
import { listMcpServersForCollection } from "@/lib/mcp/mcp-servers";
import { listApiKeysForCollection } from "@/lib/auth/api-keys";
import { listCollections } from "@/lib/providers/collections";
import { listResourceTagsById } from "@/lib/resource-tags";
import {
  countUploadedFilesForCollection,
  listUploadedFilesForCollection,
} from "@/lib/files/uploaded-files";
import { listDataSourcesForCollection } from "@/lib/data-sources/data-sources";
import { hasBrowsableContent } from "@/lib/sources/page-browse";
import { collectionUsageSummary } from "@/lib/usage/summary";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { FileText, FolderTree, Globe, Plug, RefreshCw } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SourceRow } from "./source-card";
import { DatasetSourceCard } from "./dataset-source-card";
import { CuratedSourceCard } from "./curated-source-card";
import { CollectionActions } from "./collection-actions";
import { CollectionTitleEditor } from "./_components/collection-title-editor";
import { AudienceMetadataCard } from "./_components/audience-metadata-card";
import { McpExposurePanel } from "./_components/mcp-exposure-panel";
import { FILES_PAGE_SIZE, UploadedFilesPanel } from "./uploaded-files-panel";
import { UsageSummarySection } from "@/app/[locale]/(app)/_components/usage-summary-section";
import { ResourceTagBadges } from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { AddSourceTypePicker } from "@/app/[locale]/(app)/_components/add-source-type-picker";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Collections.detail");
  return { title: t("metaTitle") };
}

export default async function CollectionPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const [t, format] = await Promise.all([getTranslations("Collections.detail"), getFormatter()]);

  const [row] = await db
    .select({ collection, model: embeddingModel })
    .from(collection)
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .where(eq(collection.slug, slug))
    .limit(1);
  if (!row) notFound();
  const { collection: c, model } = row;

  const [
    sources,
    dataSources,
    files,
    filesTotal,
    mcpServers,
    usage,
    tags,
    scopedKeys,
    allCollections,
    browsable,
  ] = await Promise.all([
    listCrawlSourcesForCollection(slug),
    listDataSourcesForCollection(slug),
    listUploadedFilesForCollection(slug, { limit: FILES_PAGE_SIZE }),
    countUploadedFilesForCollection(slug),
    listMcpServersForCollection(c.slug),
    collectionUsageSummary(c.id),
    listResourceTagsById("collection", c.id),
    listApiKeysForCollection(c.id),
    listCollections(),
    hasBrowsableContent(c.id),
  ]);

  // Wizard inputs for "Skapa API-nyckel" from the MCP tab — mirrors the
  // /api-keys page: the collection picker offers every collection (this one
  // pre-checked).
  const wizardCollections = allCollections.map((col) => ({
    id: col.id,
    slug: col.slug,
    name: col.name,
  }));

  const lastFetchedRows =
    sources.length > 0
      ? await db.execute<{ source_id: string; last_fetched: Date }>(sql`
        SELECT ds.crawl_source_id::text AS source_id, MAX(sd.fetched_at) AS last_fetched
        FROM source_document sd
        JOIN data_source ds ON ds.id = sd.data_source_id
        WHERE ds.crawl_source_id IN (${sql.join(
          sources.map((s) => sql`${s.id}::uuid`),
          sql`, `,
        )})
        GROUP BY ds.crawl_source_id
      `)
      : [];
  const lastFetchedBySource = new Map(lastFetchedRows.map((r) => [r.source_id, r.last_fetched]));
  // Overview "last indexed" spans the whole space — every source kind
  // (web/push/dataset documents via data_source.collection_id) plus manual
  // uploads (uploaded_file.processed_at). GREATEST ignores NULLs, so a space
  // with only one kind of content still resolves correctly.
  const [lastIndexedRow] = await db.execute<{ last_indexed: Date | null }>(sql`
    SELECT GREATEST(
      (SELECT MAX(sd.fetched_at)
         FROM source_document sd
         JOIN data_source ds ON ds.id = sd.data_source_id
         WHERE ds.collection_id = ${c.id}::uuid),
      (SELECT MAX(uf.processed_at)
         FROM uploaded_file uf
         WHERE uf.collection_id = ${c.id}::uuid)
    ) AS last_indexed
  `);
  const mostRecentFetched = lastIndexedRow?.last_indexed
    ? new Date(lastIndexedRow.last_indexed)
    : null;
  const pushSources = dataSources.filter((source) => source.kind === "push");
  const datasetSources = dataSources.filter((source) => source.kind === "dataset");
  const curatedSources = dataSources.filter((source) => source.kind === "curated");
  // The Källor tab shows web + push + dataset + curated sources, so the overview
  // card counts all of them. `sources` (collection_source links) is the
  // authoritative web count — the `data_source` kind=web rows are created lazily
  // and can lag.
  const sourcesCount =
    sources.length + pushSources.length + datasetSources.length + curatedSources.length;
  const nonWebSourceCount = pushSources.length + datasetSources.length + curatedSources.length;

  const embeddedSourceIds = await sourceIdsWithEmbeddings(
    sources.map((s) => s.id),
    model.id,
  );
  const sourceIds = sources.map((s) => s.id);
  const [lastTerminalRuns, inflightRuns] = sourceIds.length
    ? await Promise.all([
        db
          .select()
          .from(crawlRun)
          .where(
            and(
              inArray(crawlRun.crawlSourceId, sourceIds),
              inArray(crawlRun.status, ["completed", "failed", "cancelled"]),
            ),
          )
          .orderBy(crawlRun.crawlSourceId, desc(crawlRun.createdAt)),
        db
          .select()
          .from(crawlRun)
          .where(
            and(
              inArray(crawlRun.crawlSourceId, sourceIds),
              inArray(crawlRun.status, ["queued", "running"]),
            ),
          ),
      ])
    : [[], []];
  const lastRunBySource = new Map<string, (typeof lastTerminalRuns)[number]>();
  for (const run of lastTerminalRuns) {
    if (!lastRunBySource.has(run.crawlSourceId)) lastRunBySource.set(run.crawlSourceId, run);
  }
  const inflightRunBySource = new Map<string, (typeof inflightRuns)[number]>();
  for (const run of inflightRuns) inflightRunBySource.set(run.crawlSourceId, run);

  return (
    <div>
      <PageHeader
        backHref="/collections"
        backLabel={t("backLabel")}
        title={<CollectionTitleEditor slug={c.slug} name={c.name} />}
        subtitle={
          <span className="grid gap-2">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px]">
              <span>{c.slug}</span>
              <span aria-hidden>·</span>
              <span title={t("modelTooltip", { dim: model.dim })}>{model.name}</span>
              <span aria-hidden>·</span>
              <span>{t("dim", { dim: model.dim })}</span>
            </span>
            <ResourceTagBadges tags={tags} />
          </span>
        }
        action={
          <div className="flex items-center gap-2">
            {browsable ? (
              <Button
                variant="outline"
                nativeButton={false}
                render={<Link href={`/collections/${c.slug}/browse`} />}
              >
                <FolderTree data-icon="inline-start" strokeWidth={1.5} aria-hidden />
                {t("browseButton")}
              </Button>
            ) : null}
            <CollectionActions slug={c.slug} />
          </div>
        }
      />

      <Tabs defaultValue="overview" className="mt-8">
        <TabsList variant="line">
          <TabsTrigger value="overview">{t("tabs.overview")}</TabsTrigger>
          <TabsTrigger value="content">{t("tabs.content")}</TabsTrigger>
          <TabsTrigger value="crawls">{t("tabs.crawls")}</TabsTrigger>
          <TabsTrigger value="mcp">{t("tabs.mcp")}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <section className="mb-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="flex h-full flex-col gap-1.5 p-[18px]">
              <div className="text-muted-foreground flex items-center gap-1.5 font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase">
                <Globe className="size-3.5" strokeWidth={1.5} aria-hidden />
                <span>{t("overview.sources")}</span>
              </div>
              <div className="text-foreground font-heading text-[30px] leading-none font-bold tracking-[-0.02em] tabular-nums">
                {format.number(sourcesCount)}
              </div>
              <div className="text-muted-foreground mt-auto pt-1 text-[11px] leading-snug">
                {t("overview.sourcesHint")}
              </div>
            </Card>
            <Card className="flex h-full flex-col gap-1.5 p-[18px]">
              <div className="text-muted-foreground flex items-center gap-1.5 font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase">
                <FileText className="size-3.5" strokeWidth={1.5} aria-hidden />
                <span>{t("overview.files")}</span>
              </div>
              <div className="text-foreground font-heading text-[30px] leading-none font-bold tracking-[-0.02em] tabular-nums">
                {format.number(filesTotal)}
              </div>
              <div className="text-muted-foreground mt-auto pt-1 text-[11px] leading-snug">
                {t("overview.filesHint")}
              </div>
            </Card>
            <Card className="flex h-full flex-col gap-1.5 p-[18px]">
              <div className="text-muted-foreground flex items-center gap-1.5 font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase">
                <RefreshCw className="size-3.5" strokeWidth={1.5} aria-hidden />
                <span>{t("overview.lastCrawl")}</span>
              </div>
              <div className="text-foreground font-heading text-[22px] leading-tight font-bold tracking-[-0.02em]">
                {mostRecentFetched
                  ? format.dateTime(mostRecentFetched, {
                      day: "numeric",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })
                  : t("overview.never")}
              </div>
              <div className="text-muted-foreground mt-auto pt-1 text-[11px] leading-snug">
                {t("overview.lastCrawlHint")}
              </div>
            </Card>
            <Link href={`/mcp-servers?collection=${c.slug}`} className="block h-full">
              <Card interactive className="flex h-full flex-col gap-1.5 p-[18px]">
                <div className="text-muted-foreground flex items-center gap-1.5 font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase">
                  <Plug className="size-3.5" strokeWidth={1.5} aria-hidden />
                  <span>{t("overview.mcp")}</span>
                </div>
                <div className="text-foreground font-heading text-[30px] leading-none font-bold tracking-[-0.02em] tabular-nums">
                  {format.number(mcpServers.length)}
                </div>
                <div className="text-muted-foreground mt-auto pt-1 text-[11px] leading-snug">
                  {t("overview.mcpHint")}
                </div>
              </Card>
            </Link>
          </section>

          <section className="mb-8">
            <AudienceMetadataCard
              slug={c.slug}
              audienceDescription={c.audienceDescription}
              exampleQuestions={c.exampleQuestions}
            />
          </section>

          <UsageSummarySection summary={usage} />
        </TabsContent>

        <TabsContent value="content">
          <UploadedFilesPanel
            collectionSlug={c.slug}
            initialFiles={files}
            initialTotal={filesTotal}
          />
        </TabsContent>

        <TabsContent value="crawls">
          <section className="grid gap-3">
            <div className="flex items-baseline justify-between">
              <h2 className="text-base font-medium tracking-[-0.01em]">
                {t("crawlSourcesHeading", { count: sources.length })}
              </h2>
              <AddSourceTypePicker collectionSlug={c.slug} embeddingModelName={model.name} />
            </div>
            {sources.length === 0 ? (
              nonWebSourceCount > 0 ? (
                <div className="grid gap-2">
                  {pushSources.map((source) => (
                    <Card key={source.id} className="grid gap-2 px-4 py-3">
                      <div className="flex items-center justify-between gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-medium">{source.name}</div>
                          <div className="text-muted-foreground truncate font-mono text-[11px]">
                            /api/sources/{source.id}/documents
                          </div>
                        </div>
                        <Badge variant="soft">{t("sourceKind.push")}</Badge>
                      </div>
                    </Card>
                  ))}
                  {datasetSources.map((source) => (
                    <DatasetSourceCard
                      key={source.id}
                      collectionSlug={c.slug}
                      source={{
                        id: source.id,
                        name: source.name,
                        paused: source.paused,
                        nextRefreshAt: source.nextRefreshAt?.toISOString() ?? null,
                        refreshIntervalMinutes: source.refreshIntervalMinutes,
                      }}
                    />
                  ))}
                  {curatedSources.map((source) => (
                    <CuratedSourceCard key={source.id} source={source} />
                  ))}
                </div>
              ) : (
                <Card>
                  <CardContent>
                    <EmptyState
                      size="sm"
                      icon={<Globe className="size-4" strokeWidth={1.5} />}
                      title={t("noSourcesTitle")}
                      description={t("noSourcesDescription")}
                    />
                  </CardContent>
                </Card>
              )
            ) : (
              <div className="grid gap-3">
                {nonWebSourceCount > 0 ? (
                  <div className="grid gap-2">
                    {pushSources.map((source) => (
                      <Card key={source.id} className="grid gap-2 px-4 py-3">
                        <div className="flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <div className="text-sm font-medium">{source.name}</div>
                            <div className="text-muted-foreground truncate font-mono text-[11px]">
                              /api/sources/{source.id}/documents
                            </div>
                          </div>
                          <Badge variant="soft">{t("sourceKind.push")}</Badge>
                        </div>
                      </Card>
                    ))}
                    {datasetSources.map((source) => (
                      <DatasetSourceCard
                        key={source.id}
                        collectionSlug={c.slug}
                        source={{
                          id: source.id,
                          name: source.name,
                          paused: source.paused,
                          nextRefreshAt: source.nextRefreshAt?.toISOString() ?? null,
                          refreshIntervalMinutes: source.refreshIntervalMinutes,
                        }}
                      />
                    ))}
                    {curatedSources.map((source) => (
                      <CuratedSourceCard key={source.id} source={source} />
                    ))}
                  </div>
                ) : null}
                <div className="border-border-subtle bg-card ring-foreground/5 overflow-hidden rounded-lg border ring-1">
                  <Table className="table-fixed">
                    <colgroup>
                      <col />
                      <col className="w-28" />
                      <col className="w-32" />
                      <col className="w-36" />
                      <col className="w-12" />
                    </colgroup>
                    <TableHeader>
                      <TableRow className="hover:bg-transparent">
                        <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                          {t("sourceCol.url")}
                        </TableHead>
                        <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                          {t("sourceCol.crawlState")}
                        </TableHead>
                        <TableHead className="text-muted-foreground text-[11px] font-normal tracking-wide uppercase">
                          {t("sourceCol.embeddings")}
                        </TableHead>
                        <TableHead className="text-muted-foreground text-right text-[11px] font-normal tracking-wide uppercase">
                          {t("sourceCol.lastUpdated")}
                        </TableHead>
                        <TableHead className="pr-4" />
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {sources.map((s) => {
                        const fetched = lastFetchedBySource.get(s.id);
                        const lastRun = lastRunBySource.get(s.id) ?? null;
                        const inflightRun = inflightRunBySource.get(s.id) ?? null;
                        const statusRun = inflightRun ?? lastRun;
                        const health = computeSourceHealth({
                          source: {
                            refreshIntervalMinutes: s.refreshIntervalMinutes,
                            nextRefreshAt: s.nextRefreshAt,
                            autoRefresh: s.autoRefresh,
                            paused: s.paused,
                          },
                          lastRun,
                          runningRun: inflightRun,
                          p95DurationMs: null,
                        });
                        return (
                          <SourceRow
                            key={s.id}
                            source={s}
                            pathPrefix={s.pathPrefix}
                            collectionSlug={c.slug}
                            health={health}
                            statusRun={
                              statusRun
                                ? {
                                    status: statusRun.status,
                                    terminationReason: statusRun.terminationReason,
                                  }
                                : null
                            }
                            hasEmbeddings={embeddedSourceIds.has(s.id)}
                            lastFetchedAt={
                              fetched
                                ? format.dateTime(new Date(fetched), {
                                    day: "numeric",
                                    month: "short",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })
                                : null
                            }
                          />
                        );
                      })}
                    </TableBody>
                  </Table>
                </div>
              </div>
            )}
          </section>
        </TabsContent>

        <TabsContent value="mcp">
          <McpExposurePanel
            servers={mcpServers}
            scopedKeys={scopedKeys.map((k) => ({ id: k.id, name: k.name }))}
            collectionId={c.id}
            wizardCollections={wizardCollections}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}

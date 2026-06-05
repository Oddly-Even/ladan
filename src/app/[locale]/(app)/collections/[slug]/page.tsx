import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  collection,
  collectionSource,
  crawlRun,
  crawlSource,
  embeddingModel,
} from "@/lib/db/schema";
import {
  listCrawlSourcesForCollection,
  sourceIdsWithEmbeddings,
} from "@/lib/sources/crawl-sources";
import { computeSourceHealth } from "@/lib/health/source-health";
import { listMcpServersForCollection } from "@/lib/mcp/mcp-servers";
import { listCollections } from "@/lib/providers/collections";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import { listCompletionModels } from "@/lib/providers/completion-models";
import { listResourceTagsById } from "@/lib/resource-tags";
import {
  countUploadedFilesForCollection,
  listUploadedFilesForCollection,
} from "@/lib/files/uploaded-files";
import { listDataSourcesForCollection } from "@/lib/data-sources/data-sources";
import { listTemplatesAction } from "@/app/actions/mcp-templates";
import { collectionUsageSummary } from "@/lib/usage/summary";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Table, TableBody, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Link } from "@/i18n/navigation";
import { Globe, Plug, RefreshCw } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { SourceRow } from "./source-card";
import { CollectionActions } from "./collection-actions";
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
    templates,
    allCollectionRows,
    models,
    completionModels,
    usage,
    tags,
  ] = await Promise.all([
    listCrawlSourcesForCollection(slug),
    listDataSourcesForCollection(slug),
    listUploadedFilesForCollection(slug, { limit: FILES_PAGE_SIZE }),
    countUploadedFilesForCollection(slug),
    listMcpServersForCollection(c.id, c.slug),
    listTemplatesAction(),
    listCollections(),
    listEmbeddingModels(),
    listCompletionModels(),
    collectionUsageSummary(c.id),
    listResourceTagsById("collection", c.id),
  ]);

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
  const mostRecentFetched =
    lastFetchedRows.length > 0
      ? lastFetchedRows.reduce<Date | null>(
          (latest, row) =>
            !latest || new Date(row.last_fetched).getTime() > latest.getTime()
              ? new Date(row.last_fetched)
              : latest,
          null,
        )
      : null;
  const pushSources = dataSources.filter((source) => source.kind === "push");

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

  const modelById = new Map(models.map((m) => [m.id, m]));
  const sourceTypeRows = await db
    .select({ collectionId: collectionSource.collectionId, crawlType: crawlSource.crawlType })
    .from(collectionSource)
    .innerJoin(crawlSource, eq(crawlSource.id, collectionSource.crawlSourceId));
  const sourceTypesByCollection = new Map<string, string[]>();
  for (const row of sourceTypeRows) {
    const list = sourceTypesByCollection.get(row.collectionId) ?? [];
    if (!list.includes(row.crawlType)) list.push(row.crawlType);
    sourceTypesByCollection.set(row.collectionId, list);
  }
  const allCollections = allCollectionRows.map((col) => {
    const m = modelById.get(col.embeddingModelId);
    return {
      id: col.id,
      slug: col.slug,
      name: col.name,
      embeddingModelId: col.embeddingModelId,
      modelName: m?.name ?? "(unknown)",
      dim: m?.dim ?? 0,
      sourceCrawlTypes: sourceTypesByCollection.get(col.id) ?? [],
    };
  });

  // Model options for the template picker's judge/embedding selects. Mirrors
  // mcp-servers/page.tsx so the expose-as-MCP flow offers the same choices.
  const completionModelOptions = completionModels.map((m) => ({
    id: m.id,
    name: m.name,
    modelName: m.modelName,
    providerCredentialId: m.providerCredentialId,
  }));
  const embeddingModelOptions = models.map((m) => ({
    id: m.id,
    name: m.name,
    modelName: m.modelName,
    dim: m.dim,
    providerCredentialId: m.providerCredentialId,
  }));
  const defaultEmbeddingModelId = models.find((m) => m.isDefault)?.id;
  const defaultCompletionModelId = completionModels.find((m) => m.isDefault)?.id;

  return (
    <div>
      <PageHeader
        backHref="/collections"
        backLabel={t("backLabel")}
        title={c.name}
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
        action={<CollectionActions slug={c.slug} name={c.name} />}
      />

      <Tabs defaultValue="overview" className="mt-8">
        <TabsList variant="line">
          <TabsTrigger value="overview">{t("tabs.overview")}</TabsTrigger>
          <TabsTrigger value="content">{t("tabs.content")}</TabsTrigger>
          <TabsTrigger value="crawls">{t("tabs.crawls")}</TabsTrigger>
          <TabsTrigger value="mcp">{t("tabs.mcp")}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <section className="mb-8 grid gap-3 sm:grid-cols-3">
            <Card className="grid gap-1 px-4 py-3">
              <div className="text-muted-foreground flex items-center gap-1.5 text-[11px] tracking-wide uppercase">
                <Globe className="size-4" strokeWidth={1.5} />
                <span>{t("overview.sources")}</span>
              </div>
              <div className="text-foreground text-[20px] leading-7 font-semibold tracking-[-0.015em]">
                {format.number(sources.length)}
              </div>
              <div className="text-muted-foreground text-[11px]">{t("overview.sourcesHint")}</div>
            </Card>
            <Card className="grid gap-1 px-4 py-3">
              <div className="text-muted-foreground flex items-center gap-1.5 text-[11px] tracking-wide uppercase">
                <RefreshCw className="size-4" strokeWidth={1.5} />
                <span>{t("overview.lastCrawl")}</span>
              </div>
              <div className="text-foreground text-[20px] leading-7 font-semibold tracking-[-0.015em]">
                {mostRecentFetched
                  ? format.dateTime(mostRecentFetched, {
                      day: "numeric",
                      month: "short",
                      hour: "2-digit",
                      minute: "2-digit",
                    })
                  : t("overview.never")}
              </div>
              <div className="text-muted-foreground text-[11px]">{t("overview.lastCrawlHint")}</div>
            </Card>
            <Link href={`/mcp-servers?collection=${c.slug}`} className="block">
              <Card interactive className="grid gap-1 px-4 py-3">
                <div className="text-muted-foreground flex items-center gap-1.5 text-[11px] tracking-wide uppercase">
                  <Plug className="size-4" strokeWidth={1.5} />
                  <span>{t("overview.mcp")}</span>
                </div>
                <div className="text-foreground text-[20px] leading-7 font-semibold tracking-[-0.015em]">
                  {format.number(mcpServers.length)}
                </div>
                <div className="text-muted-foreground text-[11px]">{t("overview.mcpHint")}</div>
              </Card>
            </Link>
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
              pushSources.length > 0 ? (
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
                {pushSources.length > 0 ? (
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
                        const health = s.paused
                          ? ({ kind: "paused", reason: "" } as const)
                          : computeSourceHealth({
                              source: {
                                refreshIntervalMinutes: s.refreshIntervalMinutes,
                                nextRefreshAt: s.nextRefreshAt,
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
            collectionSlug={c.slug}
            servers={mcpServers}
            templates={templates}
            collections={allCollections}
            completionModels={completionModelOptions}
            embeddingModels={embeddingModelOptions}
            defaultEmbeddingModelId={defaultEmbeddingModelId}
            defaultCompletionModelId={defaultCompletionModelId}
          />
        </TabsContent>
      </Tabs>
    </div>
  );
}

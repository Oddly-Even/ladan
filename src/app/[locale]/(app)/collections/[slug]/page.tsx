import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, embeddingModel } from "@/lib/db/schema";
import { listMcpServersForCollection } from "@/lib/mcp/mcp-servers";
import { listApiKeysForCollection } from "@/lib/auth/api-keys";
import { listCollections } from "@/lib/providers/collections";
import { listResourceTagsById } from "@/lib/resource-tags";
import { listSourceCatalog } from "@/lib/sources/source-catalog";
import { hasBrowsableContent } from "@/lib/sources/page-browse";
import { collectionUsageSummary } from "@/lib/usage/summary";
import { loadConfig } from "@/lib/config";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { PageHeader } from "@/components/ui/page-header";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { FileText, FolderTree, Globe, Plug, RefreshCw } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CollectionActions } from "./collection-actions";
import { CollectionTitleEditor } from "./_components/collection-title-editor";
import { AudienceMetadataCard } from "./_components/audience-metadata-card";
import { McpExposurePanel } from "./_components/mcp-exposure-panel";
import { SourceCatalogPanel } from "./source-catalog-panel";
import { UsageSummarySection } from "@/app/[locale]/(app)/_components/usage-summary-section";
import { ResourceTagBadges } from "@/app/[locale]/(app)/_components/resource-tag-badges";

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

  const [catalog, mcpServers, usage, tags, scopedKeys, allCollections, browsable] =
    await Promise.all([
      listSourceCatalog(c.slug, model.id),
      listMcpServersForCollection(c.slug),
      collectionUsageSummary(c.id),
      listResourceTagsById("collection", c.id),
      listApiKeysForCollection(c.id),
      listCollections(),
      hasBrowsableContent(c.id),
    ]);

  // Wizard inputs for "Skapa API-nyckel" from the Endpoints tab — mirrors the
  // /api-keys page: the collection picker offers every collection (this one
  // pre-checked).
  const wizardCollections = allCollections.map((col) => ({
    id: col.id,
    slug: col.slug,
    name: col.name,
  }));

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

  const maxUploadMb = Math.round(loadConfig().MAX_UPLOAD_BYTES / (1024 * 1024));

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
          <TabsTrigger value="crawls">
            {t("tabs.crawls")}
            <Badge variant="soft" className="ml-2">
              {t("tabs.filesBadge")}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="endpoints">{t("tabs.mcp")}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <section className="mb-8 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <Card className="flex h-full flex-col gap-1.5 p-[18px]">
              <div className="text-muted-foreground flex items-center gap-1.5 font-mono text-[10.5px] font-medium tracking-[0.07em] uppercase">
                <Globe className="size-3.5" strokeWidth={1.5} aria-hidden />
                <span>{t("overview.sources")}</span>
              </div>
              <div className="text-foreground font-heading text-[30px] leading-none font-bold tracking-[-0.02em] tabular-nums">
                {format.number(catalog.totals.sources)}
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
                {format.number(catalog.fileTotal)}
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

        <TabsContent value="crawls">
          <SourceCatalogPanel
            collectionSlug={c.slug}
            catalog={catalog}
            maxUploadMb={maxUploadMb}
            embeddingModelName={model.name}
          />
        </TabsContent>

        <TabsContent value="endpoints">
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

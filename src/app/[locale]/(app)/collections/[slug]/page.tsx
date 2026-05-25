import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, embeddingModel } from "@/lib/db/schema";
import {
  listCrawlSourcesForCollection,
  sourceIdsWithEmbeddings,
} from "@/lib/sources/crawl-sources";
import { listMcpServersForCollection } from "@/lib/mcp/mcp-servers";
import { listCollections } from "@/lib/providers/collections";
import { listEmbeddingModels } from "@/lib/providers/embedding-models";
import { listUploadedFilesForCollection } from "@/lib/files/uploaded-files";
import { listTemplatesAction } from "@/app/actions/mcp-templates";
import { collectionUsageSummary } from "@/lib/usage/summary";
import { Card, CardContent } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { EmptyState } from "@/components/ui/empty-state";
import { Globe } from "lucide-react";
import { NewSourceDialog } from "./new-source-dialog";
import { SourceCard } from "./source-card";
import { CollectionActions } from "./collection-actions";
import { McpExposurePanel } from "./_components/mcp-exposure-panel";
import { UploadedFilesPanel } from "./uploaded-files-panel";
import { UsageSummarySection } from "@/app/[locale]/(app)/_components/usage-summary-section";

export const dynamic = "force-dynamic";

export default async function CollectionPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const t = await getTranslations("Collections.detail");

  const [row] = await db
    .select({ collection, model: embeddingModel })
    .from(collection)
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .where(eq(collection.slug, slug))
    .limit(1);
  if (!row) notFound();
  const { collection: c, model } = row;

  const [sources, files, mcpServers, templates, allCollectionRows, models, usage] =
    await Promise.all([
      listCrawlSourcesForCollection(slug),
      listUploadedFilesForCollection(slug),
      listMcpServersForCollection(c.id, c.slug),
      listTemplatesAction(),
      listCollections(),
      listEmbeddingModels(),
      collectionUsageSummary(c.id),
    ]);

  const embeddedSourceIds = await sourceIdsWithEmbeddings(
    sources.map((s) => s.id),
    model.id,
  );

  const modelById = new Map(models.map((m) => [m.id, m]));
  const allCollections = allCollectionRows.map((col) => {
    const m = modelById.get(col.embeddingModelId);
    return {
      id: col.id,
      slug: col.slug,
      name: col.name,
      embeddingModelId: col.embeddingModelId,
      modelName: m?.modelName ?? "(unknown)",
      dim: m?.dim ?? 0,
    };
  });

  return (
    <div>
      <PageHeader
        backHref="/"
        backLabel={t("backLabel")}
        title={c.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px]">
            <span>{c.slug}</span>
            <span aria-hidden>·</span>
            <span title={t("modelTooltip", { dim: model.dim })}>{model.name}</span>
            <span aria-hidden>·</span>
            <span>{model.modelName}</span>
            <span aria-hidden>·</span>
            <span>{t("dim", { dim: model.dim })}</span>
          </span>
        }
        action={<CollectionActions slug={c.slug} name={c.name} />}
      />

      <div className="grid gap-8 lg:grid-cols-[1fr_320px] lg:gap-10">
        <div className="grid gap-8">
          <section className="grid gap-3">
            <div className="flex items-baseline justify-between">
              <h2 className="text-base font-medium tracking-[-0.01em]">
                {t("crawlSourcesHeading", { count: sources.length })}
              </h2>
              <NewSourceDialog collectionSlug={c.slug} embeddingModelName={model.name} />
            </div>
            {sources.length === 0 ? (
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
            ) : (
              <div className="grid gap-3">
                {sources.map((s) => (
                  <SourceCard
                    key={s.id}
                    source={s}
                    collectionSlug={c.slug}
                    hasEmbeddings={embeddedSourceIds.has(s.id)}
                  />
                ))}
              </div>
            )}
          </section>

          <UploadedFilesPanel collectionSlug={c.slug} initialFiles={files} />

          <UsageSummarySection summary={usage} />
        </div>

        <McpExposurePanel
          collectionSlug={c.slug}
          servers={mcpServers}
          templates={templates}
          collections={allCollections}
        />
      </div>
    </div>
  );
}

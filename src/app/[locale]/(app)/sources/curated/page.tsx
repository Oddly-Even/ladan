import type { Metadata } from "next";
import { FileText, NotebookPen } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { authzFromSession } from "@/lib/auth/authz";
import { listCuratedSourcesCommand } from "@/lib/commands/curated";
import { curatedTypeCountsBySource } from "@/lib/data-sources/data-sources";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { listEmbeddingModelOptions } from "@/lib/providers/embedding-models";
import { CuratedSourcesList, type CuratedSourceCard } from "./_components/curated-sources-list";
import { NewCuratedSourceButton } from "./_components/new-curated-source-button";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Sources.curated");
  return { title: t("metaTitle") };
}

export default async function CuratedSourcesPage() {
  const authz = await authzFromSession();
  const [t, sources, collections, modelOptions] = await Promise.all([
    getTranslations("Sources.curated"),
    listCuratedSourcesCommand(authz),
    listCollectionsWithStats(),
    listEmbeddingModelOptions(),
  ]);
  const typeCounts = await curatedTypeCountsBySource(sources.map((s) => s.id));

  const cards: CuratedSourceCard[] = sources.map((s) => ({
    id: s.id,
    name: s.name,
    collectionName: s.collectionName,
    documentCount: s.documentCount,
    createdAt: new Date(s.createdAt).toISOString(),
    types: typeCounts.get(s.id) ?? [],
  }));

  const availableCollections = collections
    .filter((c) => !c.externallyManaged)
    .map((c) => ({ slug: c.slug, name: c.name, embeddingModelName: c.modelName }));

  return (
    <div className="grid gap-6">
      <PageHeader
        eyebrow={
          <>
            <FileText className="size-3.5" strokeWidth={2} aria-hidden />
            {t("eyebrow")}
          </>
        }
        title={t("title")}
        subtitle={t("subtitle")}
        action={
          <NewCuratedSourceButton
            availableCollections={availableCollections}
            embeddingModels={modelOptions.models}
            defaultEmbeddingModelId={modelOptions.defaultId}
          />
        }
      />

      {sources.length === 0 ? (
        <EmptyState
          icon={<NotebookPen className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
        />
      ) : (
        <CuratedSourcesList sources={cards} />
      )}
    </div>
  );
}

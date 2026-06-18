import type { Metadata } from "next";
import { NotebookPen } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Callout } from "@/components/ui/callout";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { ListFilterControls } from "@/app/[locale]/(app)/_components/list-filter-controls";
import { authzFromSession } from "@/lib/auth/authz";
import { listCuratedSourcesCommand } from "@/lib/commands/curated";
import { curatedTypeCountsBySource } from "@/lib/data-sources/data-sources";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { listEmbeddingModelOptions } from "@/lib/providers/embedding-models";
import { CuratedSourcesList, type CuratedSourceCard } from "./_components/curated-sources-list";
import { MarkdownMark } from "./_components/markdown-mark";
import { NewCuratedSourceButton } from "./_components/new-curated-source-button";

export const dynamic = "force-dynamic";

type SearchParams = Promise<Record<string, string | string[] | undefined>>;

function firstParam(value: string | string[] | undefined): string {
  return Array.isArray(value) ? (value[0] ?? "") : (value ?? "");
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Sources.curated");
  return { title: t("metaTitle") };
}

export default async function CuratedSourcesPage({ searchParams }: { searchParams: SearchParams }) {
  const authz = await authzFromSession();
  const params = await searchParams;
  const [t, tCommon, sources, collections, modelOptions] = await Promise.all([
    getTranslations("Sources.curated"),
    getTranslations("Common"),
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

  // URL-driven search + a "kunskapsyta" facet, mirroring the open-data catalog's
  // shared ListFilterControls toolbar rather than a bespoke in-list search box.
  const query = firstParam(params.q);
  const collectionParam = firstParam(params.collection);
  const normalizedQuery = query.trim().toLowerCase();
  const filtered = cards.filter(
    (c) =>
      (collectionParam === "" || c.collectionName === collectionParam) &&
      (!normalizedQuery || `${c.name} ${c.collectionName}`.toLowerCase().includes(normalizedQuery)),
  );
  const filteredDocs = filtered.reduce((sum, c) => sum + c.documentCount, 0);
  const collectionOptions = [...new Set(cards.map((c) => c.collectionName))].sort((a, b) =>
    a.localeCompare(b),
  );

  return (
    <div className="grid gap-6">
      <PageHeader
        eyebrow={
          <>
            <MarkdownMark className="w-3.5" />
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

      <Callout icon={<NotebookPen strokeWidth={1.75} />} title={t("whenTitle")}>
        {t("whenBody")}
      </Callout>

      {sources.length === 0 ? (
        <EmptyState
          icon={<NotebookPen className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
          primaryAction={
            <NewCuratedSourceButton
              availableCollections={availableCollections}
              embeddingModels={modelOptions.models}
              defaultEmbeddingModelId={modelOptions.defaultId}
            />
          }
        />
      ) : (
        <div>
          <ListFilterControls
            query={query}
            searchLabel={t("searchLabel")}
            searchPlaceholder={t("searchPlaceholder")}
            resetLabel={t("reset")}
            emptyLabel={tCommon("noMatches")}
            facetSearchPlaceholder={tCommon("filterSearchPlaceholder")}
            resultSummary={t("filterResults", {
              count: filtered.length,
              total: cards.length,
              docs: filteredDocs,
            })}
            filters={[
              {
                name: "collection",
                label: t("collectionLabel"),
                value: collectionParam || "all",
                options: [
                  { value: "all", label: t("allCollections") },
                  ...collectionOptions.map((name) => ({ value: name, label: name })),
                ],
              },
            ]}
          />
          <CuratedSourcesList sources={filtered} />
        </div>
      )}
    </div>
  );
}

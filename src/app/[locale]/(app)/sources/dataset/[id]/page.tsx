import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import {
  loadDataSource,
  loadDatasetSourceForEdit,
  tabularStatsForDataSources,
} from "@/lib/data-sources/data-sources";
import { loadCollectionById } from "@/lib/providers/collections";
import { SourceClassificationEditor } from "@/components/sources/source-classification";
import { listResourceTagsById } from "@/lib/resource-tags";
import { ResourceTagBadges } from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { ResourceTagEditor } from "@/app/[locale]/(app)/_components/resource-tag-editor";
import { DatasetConfigCard } from "./_components/dataset-config-card";
import { DatasetScheduleCard } from "./_components/dataset-schedule-card";
import { mapServicesByCollectionIds } from "@/lib/services/relations";
import { ServiceChips } from "@/app/[locale]/(app)/_components/service-refs";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const [t, source] = await Promise.all([getTranslations("Sources.dataset"), loadDataSource(id)]);
  return { title: source && source.kind === "dataset" ? source.name : t("notFound") };
}

export default async function DatasetSourcePage({ params }: { params: Params }) {
  const { id } = await params;
  const [t, tClass, tTags, source] = await Promise.all([
    getTranslations("Sources.dataset"),
    getTranslations("Classification"),
    getTranslations("Tags"),
    loadDataSource(id),
  ]);

  if (!source || source.kind !== "dataset") {
    return (
      <div className="grid gap-6">
        <PageHeader title={t("notFound")} />
        <Card>
          <EmptyState
            title={t("notFound")}
            description={t("notFoundDetail")}
            secondaryAction={
              <Button variant="outline" nativeButton={false} render={<Link href="/sources" />}>
                <ArrowLeft className="size-4" strokeWidth={1.75} />
                {t("backToList")}
              </Button>
            }
          />
        </Card>
      </div>
    );
  }

  const [collection, tabularStats, tagRows, editData, servicesByCollection] = await Promise.all([
    loadCollectionById(source.collectionId),
    tabularStatsForDataSources([id]),
    listResourceTagsById("data_source", id),
    loadDatasetSourceForEdit(id),
    mapServicesByCollectionIds([source.collectionId]),
  ]);
  const affectedServices = servicesByCollection.get(source.collectionId) ?? [];
  // Dataset content is uploaded_file rows with tabular metadata — never
  // source_document — so the header counts table files + rows, not documents.
  const stats = tabularStats.get(id) ?? { fileCount: 0, rowCount: 0 };
  const contentTags = tagRows
    .filter((tg) => tg.kind === "user" && tg.scope === "content")
    .map((tg) => ({ key: tg.key, label: tg.label }));

  return (
    <div className="grid gap-6">
      <div className="grid gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground w-fit gap-1.5 px-2"
          nativeButton={false}
          render={<Link href="/sources" />}
        >
          <ArrowLeft className="size-4" strokeWidth={1.75} />
          {t("backToList")}
        </Button>
        <PageHeader
          title={source.name}
          subtitle={
            stats.fileCount === 0
              ? t("subtitlePending", { collection: collection?.name ?? "—" })
              : t("subtitle", {
                  collection: collection?.name ?? "—",
                  files: stats.fileCount,
                  rows: stats.rowCount,
                })
          }
        />
        <ServiceChips services={affectedServices} anchor="knowledge" max={4} />
      </div>

      <section className="grid gap-3">
        <h2 className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
          {t("schedule.title")}
        </h2>
        <DatasetScheduleCard
          id={id}
          name={source.name}
          collectionSlug={collection?.slug ?? ""}
          paused={source.paused}
          nextRefreshAt={source.nextRefreshAt ? new Date(source.nextRefreshAt).toISOString() : null}
          refreshIntervalMinutes={source.refreshIntervalMinutes}
          services={affectedServices}
        />
      </section>

      {editData ? (
        <section className="grid gap-3">
          <h2 className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
            {t("config.title")}
          </h2>
          <DatasetConfigCard
            edit={{
              sourceId: editData.id,
              collectionSlug: editData.collectionSlug,
              title: editData.name,
              provider: editData.provider,
              name: editData.name,
              refreshIntervalMinutes: editData.refreshIntervalMinutes,
              initial: editData.payload,
            }}
          />
        </section>
      ) : null}

      <section className="grid gap-3">
        <h2 className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
          {tClass("title")}
        </h2>
        <SourceClassificationEditor
          sourceId={id}
          collectionSlug={collection?.slug ?? ""}
          authorityTier={source.authorityTier}
          sensitivity={source.sensitivity}
        />
      </section>

      <section className="grid gap-3">
        <h2 className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
          {tTags("title")}
        </h2>
        <div className="flex flex-wrap items-center gap-2">
          <ResourceTagBadges tags={tagRows} />
          <ResourceTagEditor target={{ kind: "data_source", id }} initialTags={contentTags} />
        </div>
      </section>
    </div>
  );
}

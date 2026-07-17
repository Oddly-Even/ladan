import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { listCollections } from "@/lib/providers/collections";
import { loadPushSourceAction } from "@/app/actions/sources";
import { SourceClassificationEditor } from "@/components/sources/source-classification";
import { listResourceTagsById } from "@/lib/resource-tags";
import { ResourceTagBadges } from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { ResourceTagEditor } from "@/app/[locale]/(app)/_components/resource-tag-editor";
import { PushSourceDetail } from "./push-source-detail";
import { mapServicesByCollectionIds } from "@/lib/services/relations";
import { ServiceChips } from "@/app/[locale]/(app)/_components/service-refs";

export const dynamic = "force-dynamic";

type Params = Promise<{ id: string }>;

export async function generateMetadata({ params }: { params: Params }): Promise<Metadata> {
  const { id } = await params;
  const [t, loaded] = await Promise.all([
    getTranslations("Sources.push"),
    loadPushSourceAction(id),
  ]);
  return { title: loaded ? loaded.source.name : t("detail.notFound") };
}

export default async function PushSourceDetailPage({ params }: { params: Params }) {
  const { id } = await params;
  const [t, tClass, tTags, loaded, allCollections, tagRows] = await Promise.all([
    getTranslations("Sources.push"),
    getTranslations("Classification"),
    getTranslations("Tags"),
    loadPushSourceAction(id),
    listCollections(),
    listResourceTagsById("data_source", id),
  ]);
  const contentTags = tagRows
    .filter((tg) => tg.kind === "user" && tg.scope === "content")
    .map((tg) => ({ key: tg.key, label: tg.label }));

  // Wizard inputs for "Create API key" from the push source page — mirrors the
  // /api-keys + Collection MCP-tab flow: the collection picker offers every
  // collection (this source's collection pre-checked).
  const wizardCollections = allCollections.map((col) => ({
    id: col.id,
    slug: col.slug,
    name: col.name,
  }));

  if (!loaded) {
    return (
      <div className="grid gap-6">
        <PageHeader title={t("detail.notFound")} />
        <Card>
          <EmptyState
            title={t("detail.notFound")}
            description={t("detail.notFoundDetail")}
            secondaryAction={
              <Button variant="outline" nativeButton={false} render={<Link href="/sources/push" />}>
                <ArrowLeft className="size-4" strokeWidth={1.75} />
                {t("detail.backToList")}
              </Button>
            }
          />
        </Card>
      </div>
    );
  }

  const servicesByCollection = await mapServicesByCollectionIds([loaded.source.collectionId]);
  const affectedServices = servicesByCollection.get(loaded.source.collectionId) ?? [];

  return (
    <div className="grid gap-6">
      <div className="grid gap-2">
        <Button
          variant="ghost"
          size="sm"
          className="text-muted-foreground w-fit gap-1.5 px-2"
          nativeButton={false}
          render={<Link href="/sources/push" />}
        >
          <ArrowLeft className="size-4" strokeWidth={1.75} />
          {t("detail.backToList")}
        </Button>
        <PageHeader title={loaded.source.name} />
        <ServiceChips services={affectedServices} anchor="knowledge" max={4} />
      </div>

      <section className="grid gap-3">
        <h2 className="text-muted-foreground text-[11px] font-medium tracking-wide uppercase">
          {tClass("title")}
        </h2>
        <SourceClassificationEditor
          sourceId={id}
          collectionSlug={
            allCollections.find((c) => c.id === loaded.source.collectionId)?.slug ?? ""
          }
          authorityTier={loaded.source.authorityTier}
          sensitivity={loaded.source.sensitivity}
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

      <PushSourceDetail
        id={id}
        name={loaded.source.name}
        collectionId={loaded.source.collectionId}
        paused={loaded.source.paused}
        counts={loaded.counts}
        endpointPath={`/api/sources/${id}/documents`}
        wizardCollections={wizardCollections}
        services={affectedServices}
      />
    </div>
  );
}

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
import { PushSourceDetail } from "./push-source-detail";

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
  const [t, tClass, loaded, allCollections] = await Promise.all([
    getTranslations("Sources.push"),
    getTranslations("Classification"),
    loadPushSourceAction(id),
    listCollections(),
  ]);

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

      <PushSourceDetail
        id={id}
        name={loaded.source.name}
        collectionId={loaded.source.collectionId}
        paused={loaded.source.paused}
        counts={loaded.counts}
        endpointPath={`/api/sources/${id}/documents`}
        wizardCollections={wizardCollections}
      />
    </div>
  );
}

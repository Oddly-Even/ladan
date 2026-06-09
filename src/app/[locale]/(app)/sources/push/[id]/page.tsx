import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { isSystemEndpoint, listMcpServers } from "@/lib/mcp/mcp-servers";
import { listCollections } from "@/lib/providers/collections";
import { loadPushSourceAction } from "@/app/actions/sources";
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
  const [t, loaded, allServers, allCollections] = await Promise.all([
    getTranslations("Sources.push"),
    loadPushSourceAction(id),
    listMcpServers(),
    listCollections(),
  ]);

  // Wizard inputs for "Create API key" from the push source page — mirrors the
  // /api-keys + Collection MCP-tab flow: a grant's data endpoints are the
  // api_key-mode, non-system servers; the collection picker offers every
  // collection (this source's collection pre-checked).
  const wizardServers = allServers
    .filter((s) => s.authMode === "api_key" && !isSystemEndpoint(s))
    .map((s) => ({ id: s.id, slug: s.slug, name: s.name }));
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

      <PushSourceDetail
        id={id}
        name={loaded.source.name}
        collectionId={loaded.source.collectionId}
        paused={loaded.source.paused}
        counts={loaded.counts}
        endpointPath={`/api/sources/${id}/documents`}
        wizardServers={wizardServers}
        wizardCollections={wizardCollections}
      />
    </div>
  );
}

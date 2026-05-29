import type { Metadata } from "next";
import type { ComponentType } from "react";
import { Database, FileUp, Globe, Webhook } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { listAllDataSources } from "@/lib/data-sources/data-sources";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { AddSourceTypePicker } from "@/app/[locale]/(app)/_components/add-source-type-picker";
import { SourcesTable, type SourceRow } from "./sources-table";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Sources.overview");
  return { title: t("metaTitle") };
}

export default async function SourcesPage() {
  const [sources, collections, t, format] = await Promise.all([
    listAllDataSources(),
    listCollectionsWithStats(),
    getTranslations("Sources.overview"),
    getFormatter(),
  ]);
  const availableCollections = collections
    .filter((c) => !c.externallyManaged)
    .map((c) => ({ slug: c.slug, name: c.name, embeddingModelName: c.modelName }));

  const counts = {
    web: sources.filter((source) => source.kind === "web").length,
    push: sources.filter((source) => source.kind === "push").length,
    manualUpload: sources.filter((source) => source.kind === "manual_upload").length,
  };
  const documentCount = sources.reduce((sum, source) => sum + source.documentCount, 0);

  const rows: SourceRow[] = sources.map((source) => ({
    id: source.id,
    name: source.name,
    slug: source.slug,
    kind: source.kind,
    collectionSlug: source.collectionSlug,
    collectionName: source.collectionName,
    crawlSourceId: source.crawlSourceId,
    documentCount: source.documentCount,
    failedDocumentCount: source.failedDocumentCount,
    createdAt: new Date(source.createdAt).toISOString(),
  }));

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={<AddSourceTypePicker availableCollections={availableCollections} />}
      />

      <section className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <SummaryCard
          icon={Database}
          label={t("summary.total")}
          value={format.number(sources.length)}
          detail={t("summary.totalDetail", { count: documentCount })}
        />
        <SummaryCard
          icon={Globe}
          label={t("summary.web")}
          value={format.number(counts.web)}
          detail={t("summary.webDetail")}
          href="/crawls"
        />
        <SummaryCard
          icon={Webhook}
          label={t("summary.push")}
          value={format.number(counts.push)}
          detail={t("summary.pushDetail")}
          href="/sources/push"
        />
        <SummaryCard
          icon={FileUp}
          label={t("summary.manualUpload")}
          value={format.number(counts.manualUpload)}
          detail={t("summary.manualUploadDetail")}
        />
      </section>

      {sources.length === 0 ? (
        <EmptyState
          icon={<Database className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
        />
      ) : (
        <SourcesTable rows={rows} />
      )}
    </div>
  );
}

function SummaryCard({
  icon: Icon,
  label,
  value,
  detail,
  href,
}: {
  icon: ComponentType<{ className?: string; strokeWidth?: number }>;
  label: string;
  value: string;
  detail: string;
  href?: string;
}) {
  const content = (
    <Card className="grid h-full gap-3 p-4">
      <div className="flex items-center justify-between gap-3">
        <span className="text-muted-foreground text-[12px]">{label}</span>
        <Icon className="text-muted-foreground size-4" strokeWidth={1.75} />
      </div>
      <div>
        <div className="text-foreground text-2xl font-medium tracking-tight">{value}</div>
        <p className="text-muted-foreground mt-1 text-[12px]">{detail}</p>
      </div>
    </Card>
  );

  return href ? (
    <Link href={href} className="block h-full focus-visible:outline-none">
      {content}
    </Link>
  ) : (
    content
  );
}

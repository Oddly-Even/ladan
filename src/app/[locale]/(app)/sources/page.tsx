import type { Metadata } from "next";
import type { ComponentType } from "react";
import { Database, FileUp, Globe, Webhook } from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { listAllDataSources } from "@/lib/data-sources/data-sources";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { AddSourceTypePicker } from "@/app/[locale]/(app)/_components/add-source-type-picker";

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

  return (
    <div className="grid gap-6">
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={
          <AddSourceTypePicker
            availableCollections={availableCollections}
            webHref="/crawls?new=web"
          />
        }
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
        <Card className="overflow-hidden p-0">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="text-muted-foreground px-4 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.source")}
                </TableHead>
                <TableHead className="text-muted-foreground w-36 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.kind")}
                </TableHead>
                <TableHead className="text-muted-foreground w-52 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.collection")}
                </TableHead>
                <TableHead className="text-muted-foreground w-28 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.documents")}
                </TableHead>
                <TableHead className="text-muted-foreground w-36 text-[11px] font-normal tracking-wide uppercase">
                  {t("columns.created")}
                </TableHead>
                <TableHead className="w-24 pr-4" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {sources.map((source) => {
                const href =
                  source.kind === "web" && source.crawlSourceId
                    ? `/crawls/${source.crawlSourceId}`
                    : `/collections/${source.collectionSlug}`;
                return (
                  <TableRow key={source.id}>
                    <TableCell className="px-4 py-3">
                      <div className="grid min-w-0 gap-1">
                        <Link
                          href={href}
                          className="text-foreground hover:text-brand truncate text-sm font-medium underline-offset-4 hover:underline"
                        >
                          {source.name}
                        </Link>
                        <span className="text-muted-foreground truncate font-mono text-[11px]">
                          {source.slug ?? source.id}
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="py-3">
                      <KindBadge kind={source.kind} label={t(`kind.${source.kind}`)} />
                    </TableCell>
                    <TableCell className="py-3">
                      <Link
                        href={`/collections/${source.collectionSlug}`}
                        className="text-muted-foreground hover:text-foreground truncate text-[12px] underline-offset-4 hover:underline"
                      >
                        {source.collectionName}
                      </Link>
                    </TableCell>
                    <TableCell className="py-3 font-mono text-[12px]">
                      {format.number(source.documentCount)}
                      {source.failedDocumentCount > 0 ? (
                        <span className="text-warning ml-2">
                          {t("failedCount", { count: source.failedDocumentCount })}
                        </span>
                      ) : null}
                    </TableCell>
                    <TableCell className="text-muted-foreground py-3 text-[12px]">
                      {format.dateTime(new Date(source.createdAt), { dateStyle: "medium" })}
                    </TableCell>
                    <TableCell className="py-3 pr-4 text-right">
                      <Button
                        variant="ghost"
                        size="sm"
                        nativeButton={false}
                        render={<Link href={href} />}
                      >
                        {source.kind === "web" ? t("openWeb") : t("openCollection")}
                      </Button>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </Card>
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

function KindBadge({ kind, label }: { kind: "web" | "manual_upload" | "push"; label: string }) {
  const Icon = kind === "web" ? Globe : kind === "push" ? Webhook : FileUp;
  return (
    <Badge variant="secondary" className="gap-1.5">
      <Icon className="size-3" strokeWidth={1.75} />
      {label}
    </Badge>
  );
}

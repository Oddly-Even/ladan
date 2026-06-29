"use client";

import {
  ArrowUpRight,
  FileUp,
  Globe,
  MoreHorizontal,
  NotebookPen,
  Table2,
  Webhook,
} from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable, type DataTableSelection } from "@/components/ui/data-table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { SourceClassificationBadges } from "@/components/sources/source-classification";
import { ActorLabel, type ActorLabelData } from "@/components/ui/actor-label";
import { ResourceTagEditor } from "@/app/[locale]/(app)/_components/resource-tag-editor";
import type { AuthorityTier } from "@/lib/authority/tiers";
import type { SensitivityLevel } from "@/lib/confidentiality/levels";

export type SourceRow = {
  id: string;
  name: string;
  slug: string;
  kind: "web" | "manual_upload" | "push" | "dataset" | "curated";
  authorityTier: AuthorityTier;
  sensitivity: SensitivityLevel;
  collectionSlug: string;
  collectionName: string;
  crawlSourceId: string | null;
  documentCount: number;
  failedDocumentCount: number;
  createdAt: string;
  /** Resolved creator (from the audit log), or null when unknown. */
  createdBy: ActorLabelData | null;
  createdByIsSelf: boolean;
  tags: { key: string; label: string }[];
};

function hrefFor(source: SourceRow): string {
  if (source.kind === "web" && source.crawlSourceId) return `/crawls/${source.crawlSourceId}`;
  if (source.kind === "curated") return `/sources/curated/${source.id}`;
  return `/collections/${source.collectionSlug}`;
}

function KindBadge({ kind, label }: { kind: SourceRow["kind"]; label: string }) {
  const Icon =
    kind === "web"
      ? Globe
      : kind === "push"
        ? Webhook
        : kind === "dataset"
          ? Table2
          : kind === "curated"
            ? NotebookPen
            : FileUp;
  return (
    <Badge variant="secondary" className="gap-1.5">
      <Icon className="size-3" strokeWidth={1.75} />
      {label}
    </Badge>
  );
}

export function SourcesTable({
  rows,
  selection,
}: {
  rows: SourceRow[];
  selection?: DataTableSelection<SourceRow>;
}) {
  const t = useTranslations("Sources.overview");
  const tClassification = useTranslations("Classification");
  const tCommon = useTranslations("Common");
  const format = useFormatter();

  const columns: ColumnDef<SourceRow>[] = [
    {
      id: "source",
      header: t("columns.source"),
      cell: ({ row }) => {
        const source = row.original;
        return (
          <div className="grid min-w-0 gap-1">
            <Link
              href={hrefFor(source)}
              title={source.name}
              className="text-foreground hover:text-brand truncate text-sm font-medium underline-offset-4 hover:underline"
            >
              {source.name}
            </Link>
            <span className="text-muted-foreground truncate font-mono text-[11px]">
              {source.slug}
            </span>
            {source.tags.length > 0 ? (
              <span className="flex flex-wrap gap-1 pt-0.5">
                {source.tags.map((tag) => (
                  <Badge
                    key={tag.key}
                    variant="outline"
                    className="border-tag/25 bg-tag-muted text-tag h-4 px-1.5 font-mono text-[10px] font-medium"
                  >
                    {tag.label}
                  </Badge>
                ))}
              </span>
            ) : null}
          </div>
        );
      },
      meta: { truncate: true, minWidth: "min-w-[14rem]" },
    },
    {
      id: "kind",
      header: t("columns.kind"),
      cell: ({ row }) => (
        <KindBadge kind={row.original.kind} label={t(`kind.${row.original.kind}`)} />
      ),
      meta: { width: "w-44", hideBelow: "md" },
    },
    {
      id: "classification",
      header: tClassification("title"),
      cell: ({ row }) => (
        <SourceClassificationBadges
          authorityTier={row.original.authorityTier}
          sensitivity={row.original.sensitivity}
        />
      ),
      meta: { width: "w-56", hideBelow: "lg" },
    },
    {
      id: "collection",
      header: t("columns.collection"),
      cell: ({ row }) => (
        <Link
          href={`/collections/${row.original.collectionSlug}`}
          title={row.original.collectionName}
          className="text-muted-foreground hover:text-foreground text-[12px] underline-offset-4 hover:underline"
        >
          {row.original.collectionName}
        </Link>
      ),
      meta: { width: "w-52", truncate: true, hideBelow: "lg" },
    },
    {
      id: "documents",
      header: t("columns.documents"),
      cell: ({ row }) => (
        <span className="font-mono text-[12px]">
          {format.number(row.original.documentCount)}
          {row.original.failedDocumentCount > 0 ? (
            <span className="text-warning ml-2">
              {t("failedCount", { count: row.original.failedDocumentCount })}
            </span>
          ) : null}
        </span>
      ),
      meta: { width: "w-28", hideBelow: "sm" },
    },
    {
      id: "created",
      header: t("columns.created"),
      cell: ({ row }) => (
        <span className="text-muted-foreground text-[12px]">
          {format.dateTime(new Date(row.original.createdAt), { dateStyle: "medium" })}
        </span>
      ),
      meta: { width: "w-36", hideBelow: "lg" },
    },
    {
      id: "createdBy",
      header: tCommon("createdBy"),
      cell: ({ row }) =>
        row.original.createdBy ? (
          <ActorLabel
            actor={row.original.createdBy}
            isSelf={row.original.createdByIsSelf}
            compact
          />
        ) : (
          <span className="text-muted-foreground text-[12px]">—</span>
        ),
      meta: { width: "w-44", truncate: true, hideBelow: "xl" },
    },
    {
      id: "actions",
      header: "",
      cell: ({ row }) => {
        const s = row.original;
        const isWeb = s.kind === "web" && s.crawlSourceId;
        return (
          <div className="flex items-center justify-end gap-0.5">
            <ResourceTagEditor
              compact
              target={
                isWeb
                  ? { kind: "crawl_source", id: s.crawlSourceId! }
                  : { kind: "data_source", id: s.id }
              }
              aiSuggest={isWeb ? { type: "crawl_source", resourceId: s.crawlSourceId! } : undefined}
              initialTags={s.tags}
            />
            <DropdownMenu>
              <DropdownMenuTrigger
                render={
                  <Button variant="ghost" size="icon-sm" aria-label={t("rowActions")}>
                    <MoreHorizontal />
                  </Button>
                }
              />
              <DropdownMenuContent align="end">
                <DropdownMenuItem render={<Link href={hrefFor(s)} />}>
                  <ArrowUpRight />
                  {t("goToSource")}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        );
      },
      meta: { width: "w-20", align: "right" },
    },
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      selection={selection}
      aria-label={t("title")}
    />
  );
}

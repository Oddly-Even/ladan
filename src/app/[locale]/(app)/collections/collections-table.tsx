"use client";

import { AlertTriangle } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { ActorLabel, type ActorLabelData } from "@/components/ui/actor-label";
import { Badge } from "@/components/ui/badge";
import { DataTable, type DataTableSelection } from "@/components/ui/data-table";
import { cn } from "@/lib/utils";
import type { ResourceTagRow } from "@/lib/resource-tags";
import { resourceTagLabel } from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { ResourceTagEditor } from "@/app/[locale]/(app)/_components/resource-tag-editor";

export type CollectionTableRow = {
  id: string;
  slug: string;
  name: string;
  modelName: string | null;
  dim: number | null;
  sourceCount: number;
  fileCount: number;
  mcpServerCount: number;
  lastCrawlStartedAt: string | null;
  createdAt: string;
  /** Resolved creator (from the audit log), or null when unknown. */
  createdBy: ActorLabelData | null;
  createdByIsSelf: boolean;
  tags: ResourceTagRow[];
  needAttention: number;
};

type Status = "active" | "stale" | "empty";

function computeStatus(content: number, lastCrawl: string | null, now: Date): Status {
  if (content === 0) return "empty";
  if (!lastCrawl) return "stale";
  return now.getTime() - new Date(lastCrawl).getTime() < 24 * 60 * 60 * 1000 ? "active" : "stale";
}

function statusDotClass(status: Status): string {
  switch (status) {
    case "active":
      return "bg-brand";
    case "stale":
      return "bg-warning";
    case "empty":
      return "bg-muted-foreground/40";
  }
}

export function CollectionsTable({
  rows,
  selection,
}: {
  rows: CollectionTableRow[];
  selection?: DataTableSelection<CollectionTableRow>;
}) {
  const t = useTranslations("Collections");
  const tCol = useTranslations("Collections.columns");
  const tCard = useTranslations("Collections.card");
  const tCommon = useTranslations("Common");
  const tTags = useTranslations("ResourceTags");
  const format = useFormatter();
  const now = useNow();

  const columns: ColumnDef<CollectionTableRow>[] = [
    {
      id: "name",
      header: tCol("name"),
      cell: ({ row }) => {
        const c = row.original;
        const status = computeStatus(c.sourceCount + c.fileCount, c.lastCrawlStartedAt, now);
        return (
          <div className="grid min-w-0 gap-1">
            <span className="flex min-w-0 items-center gap-2">
              <span
                aria-hidden
                className={cn("size-1.5 shrink-0 rounded-full", statusDotClass(status))}
              />
              <Link
                href={`/collections/${c.slug}`}
                title={c.name}
                className="text-foreground hover:text-brand block truncate text-sm font-medium underline-offset-4 hover:underline"
              >
                {c.name}
              </Link>
              {c.needAttention > 0 ? (
                <Badge variant="warning" className="h-4 shrink-0 gap-1 px-1.5">
                  <AlertTriangle className="size-3" strokeWidth={1.75} />
                  {format.number(c.needAttention)}
                </Badge>
              ) : null}
            </span>
            <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-muted-foreground truncate font-mono text-[11px]">{c.slug}</span>
              {c.tags.map((tag) => (
                <Badge
                  key={tag.id}
                  variant="outline"
                  className="border-tag/25 bg-tag-muted text-tag h-4 shrink-0 px-1.5 font-mono text-[10px] font-medium"
                >
                  {resourceTagLabel(tag, tTags)}
                </Badge>
              ))}
            </span>
          </div>
        );
      },
      meta: { truncate: true, minWidth: "min-w-[14rem]" },
    },
    {
      id: "model",
      header: tCol("model"),
      cell: ({ row }) =>
        row.original.modelName ? (
          <span className="text-muted-foreground truncate font-mono text-[12px]">
            {row.original.modelName}
            {row.original.dim ? ` · ${row.original.dim}d` : ""}
          </span>
        ) : (
          <span className="text-muted-foreground text-[12px]">—</span>
        ),
      meta: { width: "w-48", truncate: true, hideBelow: "xl" },
    },
    {
      id: "sources",
      header: tCol("sources"),
      cell: ({ row }) => (
        <span className="font-mono text-[12px]">{format.number(row.original.sourceCount)}</span>
      ),
      meta: { width: "w-24", align: "right" },
    },
    {
      id: "files",
      header: tCol("files"),
      cell: ({ row }) => (
        <span className="font-mono text-[12px]">
          {row.original.fileCount > 0 ? format.number(row.original.fileCount) : "—"}
        </span>
      ),
      meta: { width: "w-20", align: "right", hideBelow: "lg" },
    },
    {
      id: "endpoints",
      header: tCol("endpoints"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">
          {row.original.mcpServerCount > 0 ? format.number(row.original.mcpServerCount) : "—"}
        </span>
      ),
      meta: { width: "w-28", align: "right", hideBelow: "lg" },
    },
    {
      id: "lastCrawl",
      header: tCol("lastCrawl"),
      cell: ({ row }) => (
        <span className="text-muted-foreground text-[12px]">
          {row.original.lastCrawlStartedAt
            ? format.relativeTime(new Date(row.original.lastCrawlStartedAt), now)
            : tCard("neverCrawled")}
        </span>
      ),
      meta: { width: "w-40", hideBelow: "md" },
    },
    {
      id: "created",
      header: tCol("created"),
      cell: ({ row }) => (
        <span className="text-muted-foreground text-[12px]">
          {format.dateTime(new Date(row.original.createdAt), { day: "numeric", month: "short" })}
        </span>
      ),
      meta: { width: "w-24", hideBelow: "lg" },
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
      cell: ({ row }) => (
        <div className="flex justify-end">
          <ResourceTagEditor
            compact
            target={{ kind: "collection", slug: row.original.slug }}
            aiSuggest={{ type: "collection", resourceId: row.original.id }}
            initialTags={row.original.tags
              .filter((tg) => tg.kind === "user" && tg.scope === "content")
              .map((tg) => ({ key: tg.key, label: tg.label }))}
          />
        </div>
      ),
      meta: { width: "w-12", align: "right" },
    },
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.slug}
      selection={selection}
      aria-label={t("header.title")}
    />
  );
}

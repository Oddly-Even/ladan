"use client";

import { useState } from "react";
import { Download, MoreHorizontal, Trash2 } from "lucide-react";
import { useFormatter, useNow, useTranslations } from "next-intl";
import { toast } from "sonner";
import type { ColumnDef } from "@tanstack/react-table";

import { Link, useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/form-dialog";
import { DataTable, type DataTableSelection } from "@/components/ui/data-table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { type ActorLabelData } from "@/components/ui/actor-label";
import { CreatedByCell } from "@/components/ui/created-by";
import { ResourceTagEditor } from "@/app/[locale]/(app)/_components/resource-tag-editor";
import { bulkDeleteSourceRowsAction } from "@/app/actions/sources";

export type CuratedRow = {
  id: string;
  name: string;
  collectionSlug: string;
  collectionName: string;
  documentCount: number;
  /** OKF document-type tallies, busiest first. */
  types: { type: string; count: number }[];
  /** Latest document save (`max(source_document.updated_at)`); null when empty. */
  lastEditedAt: string | null;
  createdAt: string;
  /** Resolved creator (from the audit log), or null when unknown. */
  createdBy: ActorLabelData | null;
  createdByIsSelf: boolean;
  tags: { key: string; label: string }[];
};

function CuratedRowActions({ row }: { row: CuratedRow }) {
  const t = useTranslations("Sources.curated");
  const router = useRouter();
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [deleting, setDeleting] = useState(false);

  async function onConfirmDelete() {
    setDeleting(true);
    try {
      const result = await bulkDeleteSourceRowsAction([
        { id: row.id, kind: "curated", crawlSourceId: null },
      ]);
      if (result.failed.length > 0) {
        toast.error(t("rowActions.toastDeleteFailed"));
      } else {
        toast.success(t("rowActions.toastDeleted"));
      }
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("rowActions.toastDeleteFailed"));
    } finally {
      setDeleting(false);
      setConfirmOpen(false);
    }
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button size="icon-sm" variant="ghost" aria-label={t("rowActions.ariaLabel")}>
              <MoreHorizontal />
            </Button>
          }
        />
        <DropdownMenuContent align="end">
          {/* API routes carry no locale prefix — a plain anchor is correct here. */}
          <DropdownMenuItem render={<a href={`/api/curated/${row.id}/export`} />}>
            <Download />
            {t("rowActions.export")}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem variant="destructive" onClick={() => setConfirmOpen(true)}>
            <Trash2 />
            {t("rowActions.delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        contentClassName="sm:max-w-sm"
        title={t("rowActions.deleteTitle")}
        description={t("rowActions.deleteBody", { name: row.name, count: row.documentCount })}
        destructive
        pending={deleting}
        confirmLabel={deleting ? t("rowActions.deleting") : t("rowActions.delete")}
        onConfirm={onConfirmDelete}
      />
    </>
  );
}

export function CuratedTable({
  rows,
  selection,
}: {
  rows: CuratedRow[];
  selection?: DataTableSelection<CuratedRow>;
}) {
  const t = useTranslations("Sources.curated");
  const format = useFormatter();
  const now = useNow();

  const columns: ColumnDef<CuratedRow>[] = [
    {
      id: "name",
      header: t("columns.name"),
      cell: ({ row }) => {
        const s = row.original;
        // Hide the type breakdown when it carries no extra info: a single
        // bucket that's the default "document" fallback just restates the
        // document count (see curatedTypeCountsBySource).
        const showTypes = s.types.length > 1 || (s.types[0] && s.types[0].type !== "document");
        return (
          <div className="grid min-w-0 gap-1">
            <Link
              href={`/sources/curated/${s.id}`}
              title={s.name}
              className="text-foreground hover:text-brand truncate text-sm font-medium underline-offset-4 hover:underline"
            >
              {s.name}
            </Link>
            {showTypes || s.tags.length > 0 ? (
              <span className="flex flex-wrap items-center gap-1 pt-0.5">
                {showTypes
                  ? s.types.map((ty) => (
                      <span
                        key={ty.type}
                        className="border-border-soft bg-surface-2 text-muted-foreground inline-flex items-center gap-1 rounded-md border px-1.5 py-px font-mono text-[10px]"
                      >
                        {ty.type}
                        <b className="text-foreground tabular-nums">{ty.count}</b>
                      </span>
                    ))
                  : null}
                {s.tags.map((tag) => (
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
      // Bounded width so the title never balloons on wide viewports; the
      // content-light collection column below is the flexible slack-absorber.
      meta: { truncate: true, width: "w-[24rem]" },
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
      // Flexible (no fixed width): absorbs the table's leftover space so the
      // title column stays bounded and the columns don't drift apart.
      meta: { truncate: true, hideBelow: "lg", minWidth: "min-w-[10rem]" },
    },
    {
      id: "documents",
      header: t("columns.documents"),
      cell: ({ row }) => (
        <span className="font-mono text-[12px]">{format.number(row.original.documentCount)}</span>
      ),
      meta: { width: "w-24", hideBelow: "sm" },
    },
    {
      id: "lastEdited",
      header: t("columns.lastEdited"),
      cell: ({ row }) => {
        const iso = row.original.lastEditedAt;
        if (!iso) {
          return <span className="text-muted-foreground text-[12px]">{t("neverEdited")}</span>;
        }
        return (
          <span
            className="text-muted-foreground text-[12px] tabular-nums"
            title={format.dateTime(new Date(iso), { dateStyle: "medium", timeStyle: "short" })}
          >
            {format.relativeTime(new Date(iso), now)}
          </span>
        );
      },
      meta: { width: "w-36", hideBelow: "md" },
    },
    {
      id: "created",
      header: t("columns.created"),
      cell: ({ row }) => (
        <CreatedByCell
          createdAtIso={row.original.createdAt}
          createdBy={row.original.createdBy}
          createdByIsSelf={row.original.createdByIsSelf}
        />
      ),
      meta: { width: "w-40", hideBelow: "xl" },
    },
    {
      id: "actions",
      header: "",
      cell: ({ row }) => (
        <div className="flex items-center justify-end gap-0.5">
          <ResourceTagEditor
            compact
            target={{ kind: "data_source", id: row.original.id }}
            initialTags={row.original.tags}
          />
          <CuratedRowActions row={row.original} />
        </div>
      ),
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

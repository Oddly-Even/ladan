"use client";

import { useState, useTransition } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { ChevronDown, ChevronRight, FileSearch, ShieldCheck, ShieldOff } from "lucide-react";
import type { ColumnDef } from "@tanstack/react-table";

import { Link, useRouter } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { ConfirmDialog, FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import type { PiiKind } from "@/lib/pii/kinds";
import { addPiiSafeValueAction, removePiiSafeValueAction } from "@/app/actions/compliance";

export type IdentifierRowView = {
  kind: PiiKind;
  value: string;
  documentCount: number;
  safeId: string | null;
  safeComment: string | null;
  /**
   * Same page with `vkind`/`value` toggled — expands the row's documents
   * preview, or collapses it when the row is already expanded.
   */
  toggleHref: string;
  expanded: boolean;
};

export function IdentifiersTable({
  rows,
  canManage,
  expandedContent,
}: {
  rows: IdentifierRowView[];
  canManage: boolean;
  /** Server-rendered documents preview for the expanded row, if any. */
  expandedContent?: React.ReactNode;
}) {
  const t = useTranslations("Compliance");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [markSafeRow, setMarkSafeRow] = useState<IdentifierRowView | null>(null);
  const [comment, setComment] = useState("");
  const [removeSafeRow, setRemoveSafeRow] = useState<IdentifierRowView | null>(null);
  const [pending, startTransition] = useTransition();

  function onMarkSafe(e: React.FormEvent) {
    e.preventDefault();
    const row = markSafeRow;
    if (!row) return;
    startTransition(async () => {
      try {
        const res = await addPiiSafeValueAction({
          kind: row.kind,
          value: row.value,
          comment: comment.trim() || undefined,
        });
        toast.success(t("markSafeDialog.toastAdded", { count: res.affectedDocuments }));
        setMarkSafeRow(null);
        setComment("");
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("markSafeDialog.toastFailed"));
      }
    });
  }

  function onRemoveSafe() {
    const row = removeSafeRow;
    if (!row?.safeId) return;
    const safeId = row.safeId;
    startTransition(async () => {
      try {
        const res = await removePiiSafeValueAction(safeId);
        toast.success(t("removeSafeDialog.toastRemoved", { count: res.affectedDocuments }));
        setRemoveSafeRow(null);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("removeSafeDialog.toastFailed"));
      }
    });
  }

  const columns: ColumnDef<IdentifierRowView>[] = [
    {
      id: "kind",
      header: t("table.columnKind"),
      cell: ({ row }) => (
        <Badge variant="secondary" className="text-[10px]">
          {t(`kinds.${row.original.kind}`)}
        </Badge>
      ),
      meta: { width: "w-44" },
    },
    {
      id: "value",
      header: t("table.columnValue"),
      cell: ({ row }) => (
        <Link
          href={row.original.toggleHref}
          scroll={false}
          className={cn(
            "hover:text-brand flex items-center gap-1.5 truncate font-mono text-[12px] transition-colors",
            row.original.expanded ? "text-brand font-medium" : "",
          )}
          title={row.original.value}
        >
          {row.original.expanded ? (
            <ChevronDown className="size-3.5 shrink-0" aria-hidden />
          ) : (
            <ChevronRight className="size-3.5 shrink-0" aria-hidden />
          )}
          <span className="truncate">{row.original.value}</span>
        </Link>
      ),
      meta: { width: "w-[40%]", truncate: true },
    },
    {
      id: "documents",
      header: t("table.columnDocuments"),
      cell: ({ row }) => (
        <Link
          href={row.original.toggleHref}
          scroll={false}
          className="text-muted-foreground hover:text-brand inline-flex items-center gap-1 font-mono text-[12px] tabular-nums transition-colors"
        >
          <FileSearch className="size-3.5" aria-hidden />
          {row.original.documentCount}
        </Link>
      ),
      meta: { width: "w-28", align: "right" },
    },
    {
      id: "status",
      header: t("table.columnStatus"),
      cell: ({ row }) =>
        row.original.safeId ? (
          row.original.safeComment ? (
            <Tooltip>
              <TooltipTrigger
                render={
                  <span className="inline-flex">
                    <Badge variant="success" className="text-[10px]">
                      {t("table.safeBadge")}
                    </Badge>
                  </span>
                }
              />
              <TooltipContent side="top">{row.original.safeComment}</TooltipContent>
            </Tooltip>
          ) : (
            <Badge variant="success" className="text-[10px]">
              {t("table.safeBadge")}
            </Badge>
          )
        ) : (
          <Badge variant="warning" className="text-[10px]">
            {t("table.flaggedBadge")}
          </Badge>
        ),
      meta: { width: "w-32" },
    },
    ...(canManage
      ? [
          {
            id: "actions",
            header: () => <span className="sr-only">{tCommon("actions")}</span>,
            cell: ({ row }) =>
              row.original.safeId ? (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground h-7 text-[12px]"
                  onClick={() => setRemoveSafeRow(row.original)}
                >
                  <ShieldOff className="size-3.5" />
                  {t("table.removeSafe")}
                </Button>
              ) : (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="text-muted-foreground h-7 text-[12px]"
                  onClick={() => {
                    setComment("");
                    setMarkSafeRow(row.original);
                  }}
                >
                  <ShieldCheck className="size-3.5" />
                  {t("table.markSafe")}
                </Button>
              ),
            meta: { width: "w-44", align: "right" as const },
          } satisfies ColumnDef<IdentifierRowView>,
        ]
      : []),
  ];

  return (
    <>
      <DataTable
        columns={columns}
        data={rows}
        getRowId={(r) => `${r.kind}:${r.value}`}
        rowClassName={(r) => (r.expanded ? "bg-surface-2" : "hover:bg-surface-2")}
        rowDetail={(r) => (r.expanded ? expandedContent : null)}
      />

      <FormDialog
        open={!!markSafeRow}
        onOpenChange={(open) => {
          if (!open) setMarkSafeRow(null);
        }}
        title={t("markSafeDialog.title")}
        description={t("markSafeDialog.description")}
        onSubmit={onMarkSafe}
        submitLabel={t("markSafeDialog.submit")}
        submitting={pending}
      >
        <p className="text-muted-foreground truncate font-mono text-[12px]">{markSafeRow?.value}</p>
        <div className="grid gap-1.5">
          <Label htmlFor="safe-comment" className="text-[12px]">
            {t("markSafeDialog.commentLabel")}
          </Label>
          <Input
            id="safe-comment"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder={t("markSafeDialog.commentPlaceholder")}
            maxLength={500}
          />
        </div>
      </FormDialog>

      <ConfirmDialog
        open={!!removeSafeRow}
        onOpenChange={(open) => {
          if (!open) setRemoveSafeRow(null);
        }}
        title={t("removeSafeDialog.title")}
        description={t("removeSafeDialog.description")}
        confirmLabel={t("removeSafeDialog.confirm")}
        onConfirm={onRemoveSafe}
        pending={pending}
      >
        <p className="text-muted-foreground truncate font-mono text-[12px]">
          {removeSafeRow?.value}
        </p>
      </ConfirmDialog>
    </>
  );
}

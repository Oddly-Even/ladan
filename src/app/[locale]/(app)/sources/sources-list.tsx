"use client";

/**
 * Client wrapper adding page-scoped bulk delete to the heterogeneous sources
 * overview. Web rows delete their crawl source, push rows delete the data
 * source; manual-upload rows have no standalone delete and fail with a clear
 * message (surfaced in the partial toast).
 */
import * as React from "react";
import { Tag, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { BulkActionBar, type BulkAction } from "@/app/[locale]/(app)/_components/bulk-action-bar";
import { BulkTagSidebar } from "@/app/[locale]/(app)/_components/bulk-tag-sidebar";
import { bulkDeleteSourceRowsAction, bulkTagSourceRowsAction } from "@/app/actions/sources";
import { SourcesTable, type SourceRow } from "./sources-table";

export function SourcesList({ rows }: { rows: SourceRow[] }) {
  const t = useTranslations("BulkActions");
  const router = useRouter();
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);

  const byId = React.useMemo(() => new Map(rows.map((r) => [r.id, r])), [rows]);
  const count = selectedIds.length;

  // Quick-add suggestions: content tags already in use across the listed rows.
  const existingTags = React.useMemo(() => {
    const seen = new Map<string, { key: string; label: string }>();
    for (const row of rows) {
      for (const tag of row.tags) if (!seen.has(tag.key)) seen.set(tag.key, tag);
    }
    return [...seen.values()];
  }, [rows]);

  // AI suggest only when exactly one AI-capable (web → crawl_source) row is
  // selected. data_source kinds have no AI tagger.
  const singleAiSuggest = React.useMemo(() => {
    if (selectedIds.length !== 1) return undefined;
    const row = byId.get(selectedIds[0]!);
    return row && row.kind === "web" && row.crawlSourceId
      ? ({ type: "crawl_source", resourceId: row.crawlSourceId } as const)
      : undefined;
  }, [selectedIds, byId]);

  const actions: BulkAction[] = [
    {
      id: "tag",
      label: t("tag"),
      icon: <Tag />,
      picker: ({ open, onCancel, onPick }) => (
        <BulkTagSidebar
          open={open}
          count={count}
          existingTags={existingTags}
          aiSuggest={singleAiSuggest}
          onCancel={onCancel}
          onPick={onPick}
        />
      ),
      run: (ids, target) => {
        const tag = target ? JSON.parse(target) : null;
        if (!tag) return Promise.resolve({ succeeded: [], failed: [] });
        return bulkTagSourceRowsAction(
          ids.flatMap((id) => {
            const row = byId.get(id);
            return row ? [{ id: row.id, kind: row.kind, crawlSourceId: row.crawlSourceId }] : [];
          }),
          tag,
        );
      },
    },
    {
      id: "delete",
      label: t("delete"),
      icon: <Trash2 />,
      destructive: true,
      confirm: {
        title: t("confirmDeleteTitle", { count }),
        body: t("confirmDeleteBody"),
        confirmLabel: t("delete"),
      },
      run: (ids) =>
        bulkDeleteSourceRowsAction(
          ids.flatMap((id) => {
            const row = byId.get(id);
            return row ? [{ id: row.id, kind: row.kind, crawlSourceId: row.crawlSourceId }] : [];
          }),
        ),
    },
  ];

  return (
    <>
      <SourcesTable
        rows={rows}
        selection={{
          selectedIds,
          onChange: setSelectedIds,
          ariaLabel: {
            header: t("selectAll"),
            row: (r) => t("selectRow", { label: r.name }),
          },
        }}
      />
      <BulkActionBar
        selectedIds={selectedIds}
        actions={actions}
        onClear={() => setSelectedIds([])}
        onDone={() => router.refresh()}
      />
    </>
  );
}

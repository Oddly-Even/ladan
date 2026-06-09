"use client";

/**
 * Client wrapper adding page-scoped bulk actions to the push-sources list.
 * Push sources are homogeneous (each row is a data-source id), so delete,
 * pause, and resume fan out directly with no per-row branching.
 */
import * as React from "react";
import { Pause, Play, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { BulkActionBar, type BulkAction } from "@/app/[locale]/(app)/_components/bulk-action-bar";
import { bulkDeletePushSourcesAction, bulkSetPushSourcesPausedAction } from "@/app/actions/sources";
import { PushSourcesTable, type PushSourceRow } from "./push-sources-table";

export function PushSourcesList({ rows }: { rows: PushSourceRow[] }) {
  const t = useTranslations("BulkActions");
  const router = useRouter();
  const [selectedIds, setSelectedIds] = React.useState<string[]>([]);

  const count = selectedIds.length;

  const actions: BulkAction[] = [
    {
      id: "pause",
      label: t("pause"),
      icon: <Pause />,
      run: (ids) => bulkSetPushSourcesPausedAction(ids, true),
    },
    {
      id: "resume",
      label: t("resume"),
      icon: <Play />,
      run: (ids) => bulkSetPushSourcesPausedAction(ids, false),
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
      run: (ids) => bulkDeletePushSourcesAction(ids),
    },
  ];

  return (
    <>
      <PushSourcesTable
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

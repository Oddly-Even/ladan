"use client";

import { useTransition } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useAbility } from "@casl/react";
import { MoreHorizontal } from "lucide-react";
import type { ColumnDef } from "@tanstack/react-table";

import { useRouter } from "@/i18n/navigation";
import type { AppAbility } from "@/lib/auth/rbac";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { updateGapStatusAction } from "@/app/actions/insights";
import type { GapStatus } from "@/lib/analytics/gap-clusters";

export type GapClusterRowView = {
  id: string;
  status: GapStatus;
  themeLabel: string;
  suggestedAction: string;
  collectionName: string | null;
  queryCount: number;
  signalKinds: string[];
  exampleQueries: string[];
  lastSeen: string;
};

const STATUS_BADGE: Record<GapStatus, "secondary" | "outline"> = {
  open: "secondary",
  addressed: "outline",
  dismissed: "outline",
};

const ALL_STATUSES: GapStatus[] = ["open", "addressed", "dismissed"];

export function GapClustersTable({ rows }: { rows: GapClusterRowView[] }) {
  const t = useTranslations("Insights.index");
  const format = useFormatter();
  const router = useRouter();
  const ability = useAbility<AppAbility>();
  const canUpdate = ability.can("update", "Insights");
  const [isPending, startTransition] = useTransition();

  function setStatus(id: string, status: GapStatus) {
    startTransition(async () => {
      await updateGapStatusAction(id, { status });
      router.refresh();
    });
  }

  const columns: ColumnDef<GapClusterRowView>[] = [
    {
      id: "theme",
      header: t("columns.theme"),
      cell: ({ row }) => (
        <div className="min-w-0">
          <div className="text-foreground truncate font-medium" title={row.original.themeLabel}>
            {row.original.themeLabel}
          </div>
          <div
            className="text-muted-foreground truncate text-[12px]"
            title={row.original.suggestedAction}
          >
            {row.original.suggestedAction}
          </div>
          <div className="mt-1 flex flex-wrap gap-1">
            {row.original.signalKinds.map((k) => (
              <Badge key={k} variant="outline" className="font-mono text-[10px]">
                {t(`signalKind.${k}`)}
              </Badge>
            ))}
          </div>
        </div>
      ),
      meta: { truncate: true },
    },
    {
      id: "collection",
      header: t("columns.collection"),
      cell: ({ row }) => (
        <span className="text-muted-foreground text-[12px]">
          {row.original.collectionName ?? "—"}
        </span>
      ),
      meta: { width: "w-44", truncate: true },
    },
    {
      id: "count",
      header: t("columns.count"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">
          {format.number(row.original.queryCount)}
        </span>
      ),
      meta: { width: "w-20", align: "right" },
    },
    {
      id: "status",
      header: t("columns.status"),
      cell: ({ row }) => (
        <Badge variant={STATUS_BADGE[row.original.status]} className="text-[10px]">
          {t(`status.${row.original.status}`)}
        </Badge>
      ),
      meta: { width: "w-28" },
    },
    ...(canUpdate
      ? [
          {
            id: "actions",
            header: "",
            cell: ({ row }) => (
              <DropdownMenu>
                <DropdownMenuTrigger
                  render={
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-7"
                      aria-label={t("actions.label")}
                      disabled={isPending}
                    />
                  }
                >
                  <MoreHorizontal className="size-4" />
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end">
                  {ALL_STATUSES.filter((s) => s !== row.original.status).map((s) => (
                    <DropdownMenuItem key={s} onClick={() => setStatus(row.original.id, s)}>
                      {t(`actions.setTo.${s}`)}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            ),
            meta: { width: "w-12", align: "right" },
          } satisfies ColumnDef<GapClusterRowView>,
        ]
      : []),
  ];

  return <DataTable columns={columns} data={rows} getRowId={(r) => r.id} aria-label={t("title")} />;
}

"use client";

import { ChevronRight } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { DataTable } from "@/components/ui/data-table";
import { CostAmounts } from "@/components/cost-amounts";
import type { SessionSummary } from "@/lib/sessions/queries";
import { ServiceChip } from "@/app/[locale]/(app)/_components/service-refs";

/**
 * Session list shared by the top-level /sessions browser and the grant detail
 * tab. `showGrant` adds the grant column for the cross-grant view; the grant tab
 * hides it (every row is the same grant). `showService` leads with the owning
 * service. Each row links to the session detail.
 */
export function SessionList({
  rows,
  showGrant,
  showService = false,
}: {
  rows: SessionSummary[];
  showGrant: boolean;
  showService?: boolean;
}) {
  const t = useTranslations("Sessions");
  const format = useFormatter();

  const columns: ColumnDef<SessionSummary>[] = [
    {
      id: "started",
      header: t("columns.started"),
      cell: ({ row }) => (
        <Link
          href={`/sessions/${row.original.sessionId}`}
          className="text-foreground hover:text-brand font-mono text-[12px] whitespace-nowrap underline-offset-4 hover:underline"
        >
          {format.dateTime(new Date(row.original.lastTs), {
            dateStyle: "short",
            timeStyle: "short",
          })}
        </Link>
      ),
      meta: { width: "w-40" },
    },
    ...(showService
      ? [
          {
            id: "service",
            header: t("columns.service"),
            cell: ({ row }) =>
              row.original.service ? (
                <ServiceChip service={row.original.service} anchor="quality" />
              ) : (
                <span className="text-muted-foreground text-[12px]">{t("noService")}</span>
              ),
            meta: { width: "w-48", truncate: true },
          } satisfies ColumnDef<SessionSummary>,
        ]
      : []),
    ...(showGrant
      ? [
          {
            id: "grant",
            header: t("columns.grant"),
            cell: ({ row }) =>
              row.original.grant ? (
                <span
                  className="text-foreground truncate text-[12px]"
                  title={row.original.grant.name}
                >
                  {row.original.grant.name}
                </span>
              ) : (
                <span className="text-muted-foreground text-[12px]">{t("noGrant")}</span>
              ),
            meta: { width: "w-56", truncate: true },
          } satisfies ColumnDef<SessionSummary>,
        ]
      : []),
    {
      id: "calls",
      header: t("columns.calls"),
      cell: ({ row }) => <span className="text-[12px] tabular-nums">{row.original.callCount}</span>,
      meta: { width: "w-20" },
    },
    {
      id: "collections",
      header: t("columns.collections"),
      cell: ({ row }) => (
        <span className="text-muted-foreground text-[12px] tabular-nums">
          {row.original.collectionCount}
        </span>
      ),
      meta: { width: "w-28" },
    },
    {
      id: "result",
      header: t("columns.result"),
      cell: ({ row }) =>
        row.original.errorCount > 0 ? (
          <Badge variant="destructive" className="w-fit">
            {t("errorCount", { count: row.original.errorCount })}
          </Badge>
        ) : (
          <Badge variant="secondary" className="w-fit">
            {t("allOk")}
          </Badge>
        ),
      meta: { width: "w-28" },
    },
    {
      id: "cost",
      header: t("columns.cost"),
      cell: ({ row }) => (
        <CostAmounts amounts={row.original.cost} formatter={format} align="end" empty="—" />
      ),
      meta: { width: "w-28", align: "right" },
    },
    {
      id: "open",
      header: () => <span className="sr-only">{t("open")}</span>,
      cell: ({ row }) => (
        <Link
          href={`/sessions/${row.original.sessionId}`}
          aria-label={t("open")}
          className="text-muted-foreground hover:text-foreground inline-flex"
        >
          <ChevronRight className="size-4" />
        </Link>
      ),
      meta: { width: "w-10", align: "right" },
    },
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.sessionId}
      aria-label={t("title")}
    />
  );
}

"use client";

import { useFormatter, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { DataTable } from "@/components/ui/data-table";

export type TraceTableRow = {
  traceId: string;
  name: string;
  service: string;
  startedAt: string;
  durationMs: number;
  statusCode: "unset" | "ok" | "error";
  spanCount: number;
  errorCount: number;
};

export function TracesTable({ rows }: { rows: TraceTableRow[] }) {
  const t = useTranslations("Observability");
  const format = useFormatter();

  const columns: ColumnDef<TraceTableRow>[] = [
    {
      id: "startedAt",
      header: t("traces.columns.time"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[11px] whitespace-nowrap">
          {format.dateTime(new Date(row.original.startedAt), {
            dateStyle: "short",
            timeStyle: "medium",
          })}
        </span>
      ),
      meta: { width: "w-44" },
    },
    {
      id: "name",
      header: t("traces.columns.name"),
      cell: ({ row }) => (
        <Link
          href={`/observability/traces/${row.original.traceId}`}
          className="text-foreground font-mono text-[12px] underline-offset-4 hover:underline"
        >
          {row.original.name}
        </Link>
      ),
      meta: { truncate: true },
    },
    {
      id: "service",
      header: t("traces.columns.service"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">{row.original.service}</span>
      ),
      meta: { width: "w-36", truncate: true },
    },
    {
      id: "duration",
      header: t("traces.columns.duration"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px] whitespace-nowrap">
          {format.number(row.original.durationMs, { maximumFractionDigits: 1 })} ms
        </span>
      ),
      meta: { width: "w-28", align: "right" },
    },
    {
      id: "spans",
      header: t("traces.columns.spans"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">
          {row.original.spanCount}
        </span>
      ),
      meta: { width: "w-20", align: "right" },
    },
    {
      id: "status",
      header: t("traces.columns.status"),
      cell: ({ row }) =>
        row.original.errorCount > 0 ? (
          <Badge variant="destructive" className="w-fit">
            {t("traces.errorCount", { count: row.original.errorCount })}
          </Badge>
        ) : (
          <Badge variant="secondary" className="w-fit">
            {t("status.ok")}
          </Badge>
        ),
      meta: { width: "w-28" },
    },
  ];

  return (
    <DataTable columns={columns} data={rows} getRowId={(r) => r.traceId} aria-label={t("title")} />
  );
}

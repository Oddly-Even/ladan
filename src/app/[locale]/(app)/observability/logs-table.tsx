"use client";

import { useFormatter, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";
import { Activity } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { SeverityBadge, type SeverityBucket } from "./severity-badge";

export type LogTableRow = {
  id: string;
  ts: string;
  severity: SeverityBucket;
  severityText: string | null;
  body: string;
  traceId: string | null;
  service: string;
  scope: string | null;
};

export function LogsTable({ rows }: { rows: LogTableRow[] }) {
  const t = useTranslations("Observability");
  const format = useFormatter();

  const columns: ColumnDef<LogTableRow>[] = [
    {
      id: "ts",
      header: t("logs.columns.time"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[11px] whitespace-nowrap">
          {format.dateTime(new Date(row.original.ts), { dateStyle: "short", timeStyle: "medium" })}
        </span>
      ),
      meta: { width: "w-44" },
    },
    {
      id: "severity",
      header: t("logs.columns.severity"),
      cell: ({ row }) => (
        <SeverityBadge severity={row.original.severity} severityText={row.original.severityText} />
      ),
      meta: { width: "w-24" },
    },
    {
      id: "service",
      header: t("logs.columns.service"),
      cell: ({ row }) => (
        <div className="grid min-w-0 gap-1">
          <span className="text-foreground font-mono text-[12px]">{row.original.service}</span>
          {row.original.scope ? (
            <span className="text-muted-foreground truncate font-mono text-[11px]">
              {row.original.scope}
            </span>
          ) : null}
        </div>
      ),
      meta: { width: "w-44", truncate: true },
    },
    {
      id: "body",
      header: t("logs.columns.body"),
      cell: ({ row }) => (
        <span
          className="text-foreground line-clamp-2 font-mono text-[12px] break-all"
          title={row.original.body}
        >
          {row.original.body}
        </span>
      ),
    },
    {
      id: "trace",
      header: () => <span className="sr-only">{t("logs.openTrace")}</span>,
      cell: ({ row }) =>
        row.original.traceId ? (
          <Button
            variant="ghost"
            size="icon-sm"
            title={t("logs.openTrace")}
            nativeButton={false}
            render={<Link href={`/observability/traces/${row.original.traceId}`} />}
          >
            <Activity aria-hidden />
            <span className="sr-only">{t("logs.openTrace")}</span>
          </Button>
        ) : null,
      meta: { width: "w-12", align: "right" },
    },
  ];

  return <DataTable columns={columns} data={rows} getRowId={(r) => r.id} aria-label={t("title")} />;
}

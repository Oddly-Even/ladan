"use client";

import { useFormatter, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Badge } from "@/components/ui/badge";
import { DataTable } from "@/components/ui/data-table";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export type TraceSpanRow = {
  spanId: string;
  name: string;
  kind: string;
  service: string;
  startedAt: string;
  durationMs: number;
  statusCode: "unset" | "ok" | "error";
  statusMessage: string | null;
  depth: number;
};

export function TraceSpansTable({ rows }: { rows: TraceSpanRow[] }) {
  const t = useTranslations("Observability");
  const format = useFormatter();

  const columns: ColumnDef<TraceSpanRow>[] = [
    {
      id: "name",
      header: t("trace.columns.name"),
      cell: ({ row }) => (
        // The parent chain rendered as indentation — a flat waterfall.
        <div
          className="grid min-w-0 gap-0.5"
          style={{ paddingLeft: `${Math.min(row.original.depth, 12) * 16}px` }}
        >
          <span
            className="text-foreground truncate font-mono text-[12px]"
            title={row.original.name}
          >
            {row.original.name}
          </span>
          <span className="text-muted-foreground font-mono text-[11px]">{row.original.kind}</span>
        </div>
      ),
      meta: { truncate: true },
    },
    {
      id: "service",
      header: t("trace.columns.service"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">{row.original.service}</span>
      ),
      meta: { width: "w-36", truncate: true },
    },
    {
      id: "startedAt",
      header: t("trace.columns.time"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[11px] whitespace-nowrap">
          {format.dateTime(new Date(row.original.startedAt), { timeStyle: "medium" })}
        </span>
      ),
      meta: { width: "w-28" },
    },
    {
      id: "duration",
      header: t("trace.columns.duration"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px] whitespace-nowrap">
          {format.number(row.original.durationMs, { maximumFractionDigits: 1 })} ms
        </span>
      ),
      meta: { width: "w-28", align: "right" },
    },
    {
      id: "status",
      header: t("trace.columns.status"),
      cell: ({ row }) => {
        if (row.original.statusCode !== "error") {
          return (
            <Badge variant="secondary" className="w-fit">
              {t(`status.${row.original.statusCode}`)}
            </Badge>
          );
        }
        const badge = (
          <Badge variant="destructive" className="w-fit">
            {t("status.error")}
          </Badge>
        );
        if (!row.original.statusMessage) return badge;
        return (
          <Tooltip>
            <TooltipTrigger render={badge} />
            <TooltipContent className="max-w-sm font-mono text-[11px]">
              {row.original.statusMessage}
            </TooltipContent>
          </Tooltip>
        );
      },
      meta: { width: "w-24" },
    },
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.spanId}
      aria-label={t("trace.title")}
    />
  );
}

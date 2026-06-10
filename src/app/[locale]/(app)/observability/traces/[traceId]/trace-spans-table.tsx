"use client";

import { useFormatter, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";
import { Info } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { DataTable } from "@/components/ui/data-table";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";

export type TraceSpanEvent = {
  time: string;
  name: string;
  attributes: Record<string, unknown>;
};

export type TraceSpanRow = {
  spanId: string;
  name: string;
  kind: string;
  service: string;
  startedAt: string;
  durationMs: number;
  statusCode: "unset" | "ok" | "error";
  statusMessage: string | null;
  attributes: Record<string, unknown>;
  events: TraceSpanEvent[];
  depth: number;
};

function AttributeList({ attributes }: { attributes: Record<string, unknown> }) {
  return (
    <dl className="grid gap-0.5">
      {Object.entries(attributes).map(([key, value]) => (
        <div key={key} className="grid grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-2">
          <dt className="text-muted-foreground truncate font-mono text-[11px]" title={key}>
            {key}
          </dt>
          <dd className="text-foreground font-mono text-[11px] break-all">
            {typeof value === "string" ? value : JSON.stringify(value)}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function SpanDetailsPopover({ row, label }: { row: TraceSpanRow; label: string }) {
  const t = useTranslations("Observability");
  return (
    <Popover>
      <PopoverTrigger
        render={
          <Button variant="ghost" size="icon-sm" aria-label={label}>
            <Info aria-hidden />
          </Button>
        }
      />
      <PopoverContent align="start" className="max-h-80 w-96 overflow-y-auto">
        <div className="grid gap-3">
          {Object.keys(row.attributes).length > 0 ? (
            <section className="grid gap-1">
              <h3 className="text-foreground text-xs font-medium">{t("trace.attributes")}</h3>
              <AttributeList attributes={row.attributes} />
            </section>
          ) : null}
          {row.events.map((event, i) => (
            <section key={`${event.name}-${i}`} className="grid gap-1">
              <h3 className="text-foreground text-xs font-medium">
                {t("trace.event", { name: event.name })}
              </h3>
              <AttributeList attributes={event.attributes} />
            </section>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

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
          className="flex min-w-0 items-center gap-1"
          style={{ paddingLeft: `${Math.min(row.original.depth, 12) * 16}px` }}
        >
          <div className="grid min-w-0 gap-0.5">
            <span
              className="text-foreground truncate font-mono text-[12px]"
              title={row.original.name}
            >
              {row.original.name}
            </span>
            <span className="text-muted-foreground font-mono text-[11px]">{row.original.kind}</span>
          </div>
          {Object.keys(row.original.attributes).length > 0 || row.original.events.length > 0 ? (
            <SpanDetailsPopover row={row.original} label={t("trace.detailsLabel")} />
          ) : null}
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

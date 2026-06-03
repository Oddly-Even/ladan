"use client";

import { useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Badge } from "@/components/ui/badge";
import { DataTable } from "@/components/ui/data-table";

export type ResultRowView = {
  id: string;
  query: string;
  variant: "a" | "b";
  pAt1: number | null;
  pAt3: number | null;
  pAt5: number | null;
  mrr: number;
  ndcg: number;
  latencyMs: number;
};

function fmt(value: number | null): string {
  return value != null ? value.toFixed(2) : "—";
}

export function ResultsTable({
  rows,
  showVariant,
}: {
  rows: ResultRowView[];
  showVariant: boolean;
}) {
  const t = useTranslations("Evaluations.run");

  const num = (id: string, header: string, get: (r: ResultRowView) => number | null) => ({
    id,
    header,
    cell: ({ row }: { row: { original: ResultRowView } }) => (
      <span className="text-muted-foreground font-mono text-[12px]">{fmt(get(row.original))}</span>
    ),
    meta: { width: "w-16", align: "right" as const },
  });

  const columns: ColumnDef<ResultRowView>[] = [
    {
      id: "query",
      header: t("columns.query"),
      cell: ({ row }) => <span className="text-foreground text-[12px]">{row.original.query}</span>,
      meta: { truncate: true },
    },
    ...(showVariant
      ? [
          {
            id: "variant",
            header: t("columns.variant"),
            cell: ({ row }: { row: { original: ResultRowView } }) => (
              <Badge variant="outline" className="font-mono text-[10px] uppercase">
                {row.original.variant}
              </Badge>
            ),
            meta: { width: "w-16" },
          } satisfies ColumnDef<ResultRowView>,
        ]
      : []),
    num("pAt1", t("columns.pAt1"), (r) => r.pAt1),
    num("pAt3", t("columns.pAt3"), (r) => r.pAt3),
    num("pAt5", t("columns.pAt5"), (r) => r.pAt5),
    num("mrr", t("columns.mrr"), (r) => r.mrr),
    num("ndcg", t("columns.ndcg"), (r) => r.ndcg),
    {
      id: "latency",
      header: t("columns.latency"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">
          {row.original.latencyMs} ms
        </span>
      ),
      meta: { width: "w-20", align: "right" },
    },
  ];

  return (
    <DataTable
      columns={columns}
      data={rows}
      getRowId={(r) => r.id}
      emptyLabel={t("emptyResults")}
      aria-label={t("title")}
    />
  );
}

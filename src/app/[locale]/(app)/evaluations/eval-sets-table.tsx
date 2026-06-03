"use client";

import { useFormatter, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { Badge } from "@/components/ui/badge";
import { DataTable } from "@/components/ui/data-table";
import type { MatchGrain } from "@/lib/eval/types";

export type EvalSetRowView = {
  id: string;
  name: string;
  collectionName: string | null;
  matchGrain: MatchGrain;
  questionCount: number;
  runCount: number;
  createdAt: string;
};

export function EvalSetsTable({ rows }: { rows: EvalSetRowView[] }) {
  const t = useTranslations("Evaluations.index");
  const format = useFormatter();

  const columns: ColumnDef<EvalSetRowView>[] = [
    {
      id: "name",
      header: t("columns.name"),
      cell: ({ row }) => (
        <Link
          href={`/evaluations/${row.original.id}`}
          className="text-foreground hover:text-brand block truncate font-medium underline-offset-4 hover:underline"
        >
          {row.original.name}
        </Link>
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
      meta: { width: "w-48", truncate: true },
    },
    {
      id: "grain",
      header: t("columns.grain"),
      cell: ({ row }) => (
        <Badge variant="outline" className="font-mono text-[10px]">
          {t(`grain.${row.original.matchGrain}`)}
        </Badge>
      ),
      meta: { width: "w-28" },
    },
    {
      id: "questions",
      header: t("columns.questions"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">
          {format.number(row.original.questionCount)}
        </span>
      ),
      meta: { width: "w-24", align: "right" },
    },
    {
      id: "runs",
      header: t("columns.runs"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">
          {format.number(row.original.runCount)}
        </span>
      ),
      meta: { width: "w-20", align: "right" },
    },
  ];

  return <DataTable columns={columns} data={rows} getRowId={(r) => r.id} aria-label={t("title")} />;
}

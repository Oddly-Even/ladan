"use client";

import { useFormatter, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Link } from "@/i18n/navigation";
import { DataTable } from "@/components/ui/data-table";
import { ServiceChip } from "@/app/[locale]/(app)/_components/service-refs";
import type { ServiceRef } from "@/lib/services/relations";

export type EvalSetRowView = {
  id: string;
  name: string;
  collectionNames: string[];
  /** Owning service via the set's origin grant; null = manually scoped. */
  service: ServiceRef | null;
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
      id: "collections",
      header: t("columns.collections"),
      cell: ({ row }) => {
        const names = row.original.collectionNames;
        const text = names.length === 0 ? "—" : names.join(", ");
        return (
          <span className="text-muted-foreground text-[12px]" title={text}>
            {text}
          </span>
        );
      },
      meta: { width: "w-56", truncate: true },
    },
    {
      id: "service",
      header: t("columns.service"),
      cell: ({ row }) =>
        row.original.service ? (
          <ServiceChip service={row.original.service} anchor="quality" />
        ) : (
          <span
            className="text-faint text-[12px]"
            title={t("columns.serviceNoneTitle")}
            aria-label={t("columns.serviceNoneTitle")}
          >
            —
          </span>
        ),
      meta: { width: "w-44" },
    },
    {
      id: "questions",
      header: t("columns.questions"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">
          {format.number(row.original.questionCount)}
        </span>
      ),
      meta: { width: "w-28", align: "right" },
    },
    {
      id: "runs",
      header: t("columns.runs"),
      cell: ({ row }) => (
        <span className="text-muted-foreground font-mono text-[12px]">
          {format.number(row.original.runCount)}
        </span>
      ),
      meta: { width: "w-28", align: "right" },
    },
  ];

  return <DataTable columns={columns} data={rows} getRowId={(r) => r.id} aria-label={t("title")} />;
}

"use client";

import { Receipt } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";
import type { ColumnDef } from "@tanstack/react-table";

import { Card, CardContent } from "@/components/ui/card";
import { DataTable } from "@/components/ui/data-table";
import { EmptyState } from "@/components/ui/empty-state";
import { formatCost } from "@/lib/format";
import type { UsageSummary } from "@/lib/usage/summary";

type UsageRow = UsageSummary["rows"][number];

/**
 * Renders a per-phase + per-currency usage table for one entity
 * (collection or MCP server). One row per `(call_phase, cost_currency)`
 * pair; rows with NULL `cost_currency` represent unpriced models —
 * tokens are still counted, cost shown as `—`.
 *
 * Reads its data shape, not the entity — slotted into both the
 * collection detail page and the MCP-server detail page.
 */
export function UsageSummarySection({ summary }: { summary: UsageSummary }) {
  const t = useTranslations("Usage");
  const format = useFormatter();
  const total = summary.rows.reduce((acc, r) => acc + r.calls, 0);

  const numeric = "text-right font-mono text-[12px]";
  const columns: ColumnDef<UsageRow>[] = [
    {
      id: "phase",
      header: t("columns.phase"),
      cell: ({ row }) => <span className="font-mono text-[12px]">{row.original.phase}</span>,
      meta: { truncate: true },
    },
    {
      id: "calls",
      header: t("columns.calls"),
      cell: ({ row }) => format.number(row.original.calls),
      meta: { width: "w-28", align: "right", cellClassName: numeric },
    },
    {
      id: "inputTokens",
      header: t("columns.inputTokens"),
      cell: ({ row }) => format.number(row.original.inputTokens),
      meta: { width: "w-36", align: "right", cellClassName: numeric },
    },
    {
      id: "outputTokens",
      header: t("columns.outputTokens"),
      cell: ({ row }) =>
        row.original.outputTokens == null ? "—" : format.number(row.original.outputTokens),
      meta: { width: "w-36", align: "right", cellClassName: `${numeric} text-muted-foreground` },
    },
    {
      id: "cost",
      header: t("columns.cost"),
      cell: ({ row }) =>
        row.original.costTotal == null || row.original.currency == null ? (
          <span className="text-muted-foreground">—</span>
        ) : (
          formatCost(Number(row.original.costTotal), row.original.currency, format)
        ),
      meta: { width: "w-32", align: "right", cellClassName: numeric },
    },
  ];

  return (
    <section className="grid gap-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-base font-medium tracking-[-0.01em]">
          {t("header", { days: summary.sinceDays })}
        </h2>
        <span className="text-muted-foreground text-[12px]">{t("calls", { count: total })}</span>
      </div>
      {summary.rows.length === 0 ? (
        <Card>
          <CardContent>
            <EmptyState
              icon={<Receipt className="size-5" strokeWidth={1.5} />}
              title={t("emptyTitle")}
              description={
                <span className="mx-auto block max-w-[46ch]">{t("emptyDescription")}</span>
              }
              className="py-[34px]"
            />
          </CardContent>
        </Card>
      ) : (
        <DataTable
          columns={columns}
          data={summary.rows}
          getRowId={(r) => `${r.phase}:${r.currency ?? "none"}`}
        />
      )}
    </section>
  );
}

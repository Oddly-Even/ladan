"use client";

import { useTranslations } from "next-intl";
import { Info, Scale } from "lucide-react";
import type { ColumnDef } from "@tanstack/react-table";

import { Badge } from "@/components/ui/badge";
import { DataTable } from "@/components/ui/data-table";
import {
  Popover,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
} from "@/components/ui/popover";
import { cn } from "@/lib/utils";

export type ResultRowView = {
  id: string;
  query: string;
  variant: "a" | "b";
  pAt1: number | null;
  pAt3: number | null;
  pAt5: number | null;
  mrr: number;
  ndcg: number;
  judgeScore: number | null;
  judgeReasoning: string | null;
  latencyMs: number;
};

function fmt(value: number | null): string {
  return value != null ? value.toFixed(2) : "—";
}

/** Colour the judge score so a glance reads pass / partial / fail. */
function judgeVariant(score: number): "success" | "warning" | "destructive" {
  if (score >= 0.7) return "success";
  if (score >= 0.4) return "warning";
  return "destructive";
}

export type MetricKey = "pAt1" | "mrr" | "ndcg" | "judge";

/**
 * A metric label that opens an info popover explaining what the number means.
 * Reused by the run summary card and the A/B comparison card.
 */
export function MetricLabel({ metric }: { metric: MetricKey }) {
  const t = useTranslations("Evaluations.run");
  return (
    <Popover>
      <PopoverTrigger className="text-muted-foreground hover:text-foreground inline-flex w-fit items-center gap-1 text-[10px] tracking-wide uppercase transition-colors">
        {t(`metrics.${metric}`)}
        <Info className="size-3 opacity-50" aria-hidden />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72">
        <PopoverTitle className="font-mono text-[12px]">{t(`metrics.${metric}`)}</PopoverTitle>
        <PopoverDescription className="text-[12px] leading-relaxed">
          {t(`metrics.explain.${metric}`)}
        </PopoverDescription>
      </PopoverContent>
    </Popover>
  );
}

export function ResultsTable({
  rows,
  showVariant,
  showJudge,
}: {
  rows: ResultRowView[];
  showVariant: boolean;
  showJudge: boolean;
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
      cell: ({ row }) => <QueryCell r={row.original} showJudge={showJudge} />,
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
    ...(showJudge
      ? [
          {
            id: "judge",
            header: t("columns.judge"),
            cell: ({ row }: { row: { original: ResultRowView } }) =>
              row.original.judgeScore != null ? (
                <Badge
                  variant={judgeVariant(row.original.judgeScore)}
                  className="font-mono text-[10px]"
                >
                  {row.original.judgeScore.toFixed(2)}
                </Badge>
              ) : (
                <span className="text-muted-foreground font-mono text-[12px]">—</span>
              ),
            meta: { width: "w-16", align: "right" as const },
          } satisfies ColumnDef<ResultRowView>,
        ]
      : []),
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

/**
 * Query cell with a judge-verdict popover. The reasoning can be a paragraph and
 * the table is `table-fixed` + `overflow-hidden`, so an inline expand always
 * clips; instead a short trigger link opens a portaled popover (floats outside
 * the table) with the score + full, freely-wrapping reasoning.
 */
function QueryCell({ r, showJudge }: { r: ResultRowView; showJudge: boolean }) {
  const t = useTranslations("Evaluations.run");
  const verdict = showJudge && (r.judgeReasoning != null || r.judgeScore != null);
  // A null score with a reasoning means the judge errored (timeout etc.).
  const failed = r.judgeScore == null && r.judgeReasoning != null;
  return (
    <div className="grid min-w-0 grid-cols-1 gap-1 py-0.5">
      <span className="text-foreground text-[12px]">{r.query}</span>
      {verdict ? (
        <Popover>
          <PopoverTrigger
            className={cn(
              "flex w-fit items-center gap-1 text-[11px] leading-snug transition-colors",
              failed
                ? "text-warning hover:text-warning/80"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Scale className="size-3 shrink-0" aria-hidden />
            {failed ? t("judgeFailedLink") : t("judgeLink")}
          </PopoverTrigger>
          <PopoverContent align="start" className="w-96">
            <PopoverHeader className="flex-row items-center gap-2">
              <Scale className="text-muted-foreground size-3.5 shrink-0" aria-hidden />
              <PopoverTitle className="flex-1">{t("verdictTitle")}</PopoverTitle>
              {r.judgeScore != null ? (
                <Badge variant={judgeVariant(r.judgeScore)} className="font-mono text-[10px]">
                  {r.judgeScore.toFixed(2)}
                </Badge>
              ) : null}
            </PopoverHeader>
            <PopoverDescription className="text-[12px] leading-relaxed">
              {r.judgeReasoning ?? "—"}
            </PopoverDescription>
          </PopoverContent>
        </Popover>
      ) : null}
    </div>
  );
}

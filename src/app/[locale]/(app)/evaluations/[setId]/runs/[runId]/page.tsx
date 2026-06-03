import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";

import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { requireCan } from "@/lib/auth/authz";
import { getRun, getRunCost, getRunResults } from "@/lib/eval/store";
import { formatCost } from "@/lib/format";
import { MetricLabel, ResultsTable, type MetricKey, type ResultRowView } from "./results-table";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Evaluations.run");
  return { title: t("metaTitle") };
}

function pick(arr: number[] | undefined, i: number): number | null {
  return arr && arr.length > i ? arr[i]! : null;
}

export default async function EvalRunPage({
  params,
}: {
  params: Promise<{ setId: string; runId: string }>;
}) {
  await requireCan("manage", "Evaluation");
  const { setId, runId } = await params;
  const run = await getRun(runId);
  if (!run || run.evalSetId !== setId) notFound();

  const [results, cost, format, t] = await Promise.all([
    getRunResults(runId),
    getRunCost(runId),
    getFormatter(),
    getTranslations("Evaluations.run"),
  ]);

  const hasJudge = run.judgeCompletionModelId != null;
  const rows: ResultRowView[] = results.map(({ result, query }) => ({
    id: result.id,
    query,
    variant: result.variant,
    pAt1: pick(result.precisionAtK, 0),
    pAt3: pick(result.precisionAtK, 2),
    pAt5: pick(result.precisionAtK, 4),
    mrr: result.mrr,
    ndcg: result.ndcg,
    judgeScore: result.judgeScore,
    judgeReasoning: result.judgeReasoning,
    latencyMs: result.latencyMs,
  }));

  const summary = run.summary;

  return (
    <div>
      <PageHeader
        backHref={`/evaluations/${setId}`}
        backLabel={t("backLabel")}
        title={t("title")}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2">
            <span>{t("statusLine", { status: t(`status.${run.status}`) })}</span>
            {cost && cost.costTotal > 0 ? (
              <>
                <span aria-hidden>·</span>
                <span className="font-mono">
                  {t("costLabel")} {formatCost(cost.costTotal, cost.currency, format)}
                </span>
              </>
            ) : null}
            {summary?.judgeFailures ? (
              <>
                <span aria-hidden>·</span>
                <span className="text-warning">
                  {t("judgeFailed", { count: summary.judgeFailures })}
                </span>
              </>
            ) : null}
          </span>
        }
      />

      {summary?.b ? (
        <ComparisonCard
          labels={{
            title: t("comparison.title"),
            armA: t("comparison.armA"),
            armB: t("comparison.armB"),
            delta: t("comparison.delta"),
          }}
          rows={[
            {
              metric: "pAt1" as const,
              a: summary.a.meanPrecisionAtK[0],
              b: summary.b.meanPrecisionAtK[0],
            },
            { metric: "mrr" as const, a: summary.a.meanMrr, b: summary.b.meanMrr },
            { metric: "ndcg" as const, a: summary.a.meanNdcg, b: summary.b.meanNdcg },
            ...(summary.a.meanJudgeScore != null || summary.b.meanJudgeScore != null
              ? [
                  {
                    metric: "judge" as const,
                    a: summary.a.meanJudgeScore,
                    b: summary.b.meanJudgeScore,
                  },
                ]
              : []),
          ]}
        />
      ) : summary?.a ? (
        <Card className="mb-4 grid gap-2 px-4 py-3">
          <div className="text-muted-foreground text-[11px] tracking-wide uppercase">
            {t("summaryLabel")}
          </div>
          <div className="grid grid-cols-2 gap-3 font-mono text-[12px] sm:grid-cols-4">
            <Metric metric="pAt1" value={summary.a.meanPrecisionAtK[0]} />
            <Metric metric="mrr" value={summary.a.meanMrr} />
            <Metric metric="ndcg" value={summary.a.meanNdcg} />
            {summary.a.meanJudgeScore != null ? (
              <Metric metric="judge" value={summary.a.meanJudgeScore} />
            ) : null}
          </div>
        </Card>
      ) : null}

      <ResultsTable rows={rows} showVariant={summary?.b != null} showJudge={hasJudge} />
    </div>
  );
}

function Metric({ metric, value }: { metric: MetricKey; value: number | undefined }) {
  return (
    <div className="grid gap-0.5">
      <MetricLabel metric={metric} />
      <span className="text-foreground text-[15px]">{value != null ? value.toFixed(2) : "—"}</span>
    </div>
  );
}

function ComparisonCard({
  labels,
  rows,
}: {
  labels: { title: string; armA: string; armB: string; delta: string };
  rows: { metric: MetricKey; a: number | undefined; b: number | undefined }[];
}) {
  return (
    <Card className="mb-4 overflow-hidden p-0">
      <div className="grid grid-cols-[1fr_auto_auto_auto] items-center gap-x-6 px-4 py-2.5 text-[10px] tracking-wide uppercase">
        <span className="text-muted-foreground">{labels.title}</span>
        <span className="text-muted-foreground w-16 text-right">{labels.armA}</span>
        <span className="text-muted-foreground w-16 text-right">{labels.armB}</span>
        <span className="text-muted-foreground w-20 text-right">{labels.delta}</span>
      </div>
      {rows.map((m) => {
        const delta = m.a != null && m.b != null ? m.b - m.a : null;
        return (
          <div
            key={m.metric}
            className="border-border-subtle grid grid-cols-[1fr_auto_auto_auto] items-center gap-x-6 border-t px-4 py-2 font-mono text-[12px]"
          >
            <MetricLabel metric={m.metric} />
            <span className="text-foreground w-16 text-right">
              {m.a != null ? m.a.toFixed(2) : "—"}
            </span>
            <span className="text-foreground w-16 text-right">
              {m.b != null ? m.b.toFixed(2) : "—"}
            </span>
            <span
              className={
                "w-20 text-right " +
                (delta == null || Math.abs(delta) < 0.005
                  ? "text-muted-foreground"
                  : delta > 0
                    ? "text-success"
                    : "text-destructive")
              }
            >
              {delta == null
                ? "—"
                : `${delta > 0 ? "+" : delta < 0 ? "−" : ""}${Math.abs(delta).toFixed(2)}`}
            </span>
          </div>
        );
      })}
    </Card>
  );
}

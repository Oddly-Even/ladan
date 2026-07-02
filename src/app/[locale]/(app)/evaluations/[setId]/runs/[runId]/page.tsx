import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";

import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { requireCan } from "@/lib/auth/authz";
import { getRun, getRunCost, getRunResults } from "@/lib/eval/store";
import type { ArmRollup } from "@/lib/eval/types";
import { formatCost } from "@/lib/format";
import { MetricLabel, ResultsTable, type MetricKey, type ResultRowView } from "./results-table";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Evaluations.run");
  return { title: t("metaTitle") };
}

function pick(arr: number[] | null | undefined, i: number): number | null {
  return arr && arr.length > i ? arr[i]! : null;
}

/** The metric rows for a rollup, by its family — drives summary + comparison. */
function familyMetrics(rollup: ArmRollup): { metric: MetricKey; value: number | undefined }[] {
  if (rollup.metricKind === "toolflow") {
    return [
      { metric: "toolCallRate", value: rollup.toolCallRate },
      ...(rollup.routingAccuracy != null
        ? [{ metric: "routing" as const, value: rollup.routingAccuracy }]
        : []),
      ...(rollup.noToolCompliance != null
        ? [{ metric: "noToolCompliance" as const, value: rollup.noToolCompliance }]
        : []),
      ...(rollup.meanExtraneousCalls != null
        ? [{ metric: "extraneous" as const, value: rollup.meanExtraneousCalls }]
        : []),
      { metric: "steps", value: rollup.meanStepsUsed },
      { metric: "citePrec", value: rollup.meanCitationPrecision },
      { metric: "citeRec", value: rollup.meanCitationRecall },
      ...(rollup.meanAnswerScore != null
        ? [{ metric: "answer" as const, value: rollup.meanAnswerScore }]
        : []),
    ];
  }
  if (rollup.metricKind === "answer") {
    return [
      { metric: "citePrec", value: rollup.meanCitationPrecision },
      { metric: "citeRec", value: rollup.meanCitationRecall },
      ...(rollup.meanAnswerScore != null
        ? [{ metric: "answer" as const, value: rollup.meanAnswerScore }]
        : []),
    ];
  }
  return [
    { metric: "pAt1", value: rollup.meanPrecisionAtK[0] },
    { metric: "mrr", value: rollup.meanMrr },
    { metric: "ndcg", value: rollup.meanNdcg },
    ...(rollup.meanJudgeScore != null
      ? [{ metric: "judge" as const, value: rollup.meanJudgeScore }]
      : []),
  ];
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
  const rows: ResultRowView[] = results.map(
    ({
      result,
      query,
      expectedSourceIds,
      expectedSources,
      referenceAnswer,
      expectedTools,
      noToolExpected,
    }) => ({
      id: result.id,
      query,
      variant: result.variant,
      metricKind: result.metricKind,
      pAt1: pick(result.precisionAtK, 0),
      pAt3: pick(result.precisionAtK, 2),
      pAt5: pick(result.precisionAtK, 4),
      mrr: result.mrr,
      ndcg: result.ndcg,
      judgeScore: result.judgeScore,
      judgeReasoning: result.judgeReasoning,
      citationPrecision: result.citationPrecision,
      citationRecall: result.citationRecall,
      answerScore: result.answerScore,
      answerReasoning: result.answerReasoning,
      answerText: result.answerText,
      calledAnyTool: result.calledAnyTool,
      knowledgeCalls: result.knowledgeCalls,
      routingFirstCorrect: result.routingFirstCorrect,
      routingAnyCorrect: result.routingAnyCorrect,
      extraneousCalls: result.extraneousCalls,
      stepsUsed: result.stepsUsed,
      transcript: result.transcript,
      expectedTools,
      noToolExpected,
      latencyMs: result.latencyMs,
      hits: result.hits,
      hitIds: result.hitIds,
      citations: result.citations,
      expectedSourceIds,
      expectedSources,
      referenceAnswer,
    }),
  );

  const showRetrieval = rows.some((r) => r.metricKind === "retrieval");
  const showAnswer = rows.some((r) => r.metricKind === "answer");
  const showToolflow = rows.some((r) => r.metricKind === "toolflow");
  const summary = run.summary;
  const sameFamily = summary?.b != null && summary.a.metricKind === summary.b.metricKind;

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

      {summary?.b != null && sameFamily ? (
        <ComparisonCard
          labels={{
            title: t("comparison.title"),
            armA: t("comparison.armA"),
            armB: t("comparison.armB"),
            delta: t("comparison.delta"),
          }}
          rows={familyMetrics(summary.a).map((m, i) => ({
            metric: m.metric,
            a: m.value,
            b: familyMetrics(summary.b!)[i]?.value,
          }))}
        />
      ) : summary?.b != null ? (
        <div className="mb-4 grid gap-3 sm:grid-cols-2">
          <SummaryCard label={t("comparison.armA")} rollup={summary.a} />
          <SummaryCard label={t("comparison.armB")} rollup={summary.b} />
        </div>
      ) : summary?.a ? (
        <SummaryCard label={t("summaryLabel")} rollup={summary.a} className="mb-4" />
      ) : null}

      <ResultsTable
        rows={rows}
        showVariant={summary?.b != null}
        showRetrieval={showRetrieval}
        showAnswer={showAnswer}
        showToolflow={showToolflow}
        showJudge={hasJudge}
      />
    </div>
  );
}

function SummaryCard({
  label,
  rollup,
  className,
}: {
  label: string;
  rollup: ArmRollup;
  className?: string;
}) {
  const metrics = familyMetrics(rollup);
  return (
    <Card className={`grid gap-2 px-4 py-3 ${className ?? ""}`}>
      <div className="text-muted-foreground text-[11px] tracking-wide uppercase">{label}</div>
      <div className="grid grid-cols-2 gap-3 font-mono text-[12px] sm:grid-cols-4">
        {metrics.map((m) => (
          <Metric key={m.metric} metric={m.metric} value={m.value} />
        ))}
      </div>
    </Card>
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

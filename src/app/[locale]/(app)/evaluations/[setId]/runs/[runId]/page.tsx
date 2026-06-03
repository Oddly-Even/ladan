import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { requireCan } from "@/lib/auth/authz";
import { getRun, getRunResults } from "@/lib/eval/store";
import { ResultsTable, type ResultRowView } from "./results-table";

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

  const [results, t] = await Promise.all([
    getRunResults(runId),
    getTranslations("Evaluations.run"),
  ]);

  const rows: ResultRowView[] = results.map(({ result, query }) => ({
    id: result.id,
    query,
    variant: result.variant,
    pAt1: pick(result.precisionAtK, 0),
    pAt3: pick(result.precisionAtK, 2),
    pAt5: pick(result.precisionAtK, 4),
    mrr: result.mrr,
    ndcg: result.ndcg,
    latencyMs: result.latencyMs,
  }));

  const summary = run.summary;

  return (
    <div>
      <PageHeader
        backHref={`/evaluations/${setId}`}
        backLabel={t("backLabel")}
        title={t("title")}
        subtitle={t("statusLine", { status: t(`status.${run.status}`) })}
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
              label: t("metrics.pAt1"),
              a: summary.a.meanPrecisionAtK[0],
              b: summary.b.meanPrecisionAtK[0],
            },
            { label: t("metrics.mrr"), a: summary.a.meanMrr, b: summary.b.meanMrr },
            { label: t("metrics.ndcg"), a: summary.a.meanNdcg, b: summary.b.meanNdcg },
          ]}
        />
      ) : summary?.a ? (
        <Card className="mb-4 grid gap-2 px-4 py-3">
          <div className="text-muted-foreground text-[11px] tracking-wide uppercase">
            {t("summaryLabel")}
          </div>
          <div className="grid grid-cols-3 gap-3 font-mono text-[12px]">
            <Metric label={t("metrics.pAt1")} value={summary.a.meanPrecisionAtK[0]} />
            <Metric label={t("metrics.mrr")} value={summary.a.meanMrr} />
            <Metric label={t("metrics.ndcg")} value={summary.a.meanNdcg} />
          </div>
        </Card>
      ) : null}

      <ResultsTable rows={rows} showVariant={summary?.b != null} />
    </div>
  );
}

function Metric({ label, value }: { label: string; value: number | undefined }) {
  return (
    <div className="grid gap-0.5">
      <span className="text-muted-foreground text-[10px] tracking-wide uppercase">{label}</span>
      <span className="text-foreground text-[15px]">{value != null ? value.toFixed(2) : "—"}</span>
    </div>
  );
}

function ComparisonCard({
  labels,
  rows,
}: {
  labels: { title: string; armA: string; armB: string; delta: string };
  rows: { label: string; a: number | undefined; b: number | undefined }[];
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
            key={m.label}
            className="border-border-subtle grid grid-cols-[1fr_auto_auto_auto] items-center gap-x-6 border-t px-4 py-2 font-mono text-[12px]"
          >
            <span className="text-muted-foreground text-[11px] tracking-wide uppercase">
              {m.label}
            </span>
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

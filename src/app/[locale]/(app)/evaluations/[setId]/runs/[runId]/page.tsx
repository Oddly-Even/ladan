import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { requireCan } from "@/lib/auth/authz";
import { getRun, getRunResults } from "@/lib/eval/store";
import type { ArmRollup } from "@/lib/eval/types";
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
  const arms: { key: "a" | "b"; rollup: ArmRollup }[] = [];
  if (summary?.a) arms.push({ key: "a", rollup: summary.a });
  if (summary?.b) arms.push({ key: "b", rollup: summary.b });

  return (
    <div>
      <PageHeader
        backHref={`/evaluations/${setId}`}
        backLabel={t("backLabel")}
        title={t("title")}
        subtitle={t("statusLine", { status: t(`status.${run.status}`) })}
      />

      {arms.length > 0 ? (
        <section className="mb-4 grid gap-3 sm:grid-cols-2">
          {arms.map(({ key, rollup }) => (
            <Card key={key} className="grid gap-2 px-4 py-3">
              <div className="text-muted-foreground text-[11px] tracking-wide uppercase">
                {arms.length > 1
                  ? t("armLabel", { variant: key.toUpperCase() })
                  : t("summaryLabel")}
              </div>
              <div className="grid grid-cols-3 gap-3 font-mono text-[12px]">
                <Metric label={t("metrics.pAt1")} value={rollup.meanPrecisionAtK[0]} />
                <Metric label={t("metrics.mrr")} value={rollup.meanMrr} />
                <Metric label={t("metrics.ndcg")} value={rollup.meanNdcg} />
              </div>
            </Card>
          ))}
        </section>
      ) : null}

      <ResultsTable rows={rows} showVariant={arms.length > 1} />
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

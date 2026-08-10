import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getLocale, getTranslations } from "next-intl/server";

import { AlertTriangle, ArrowRight } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Callout } from "@/components/ui/callout";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Link } from "@/i18n/navigation";
import { requireCan } from "@/lib/auth/authz";
import {
  evalRunCosts,
  getEvalSet,
  getEvalSetConfig,
  listQuestions,
  listRuns,
} from "@/lib/eval/store";
import { listEvalArmOptions } from "@/lib/eval/arm-options";
import { KNOWLEDGE_TOOL_KINDS } from "@/lib/eval/tool-categories";
import { defaultToolTitle } from "@/lib/mcp/i18n/tool-titles";
import { listCompletionModels } from "@/lib/providers/completion-models";
import type { AppLocale } from "@/i18n/routing";
import { mapServicesByGrantIds } from "@/lib/services/relations";
import { ServiceChip } from "@/app/[locale]/(app)/_components/service-refs";
import { EvalSetTabs, type EvalTab } from "./_components/eval-set-tabs";
import { EvalSetTitleEditor } from "./_components/eval-set-title-editor";
import { QuestionsPanel, type QuestionView } from "./_components/questions-panel";
import { RunsPanel, type RunView } from "./_components/runs-panel";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ setId: string }>;
}): Promise<Metadata> {
  const { setId } = await params;
  const [set, t] = await Promise.all([getEvalSet(setId), getTranslations("Evaluations.detail")]);
  return { title: set?.name ?? t("metaFallback") };
}

export default async function EvalSetPage({
  params,
  searchParams,
}: {
  params: Promise<{ setId: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  await requireCan("manage", "Evaluation");
  const { setId } = await params;
  const { tab } = await searchParams;
  const initialTab: EvalTab = tab === "runs" ? "runs" : "questions";
  const set = await getEvalSet(setId);
  if (!set) notFound();

  const [questions, runs, completionModels, armOptions, config, t] = await Promise.all([
    listQuestions(setId),
    listRuns(setId),
    listCompletionModels(),
    listEvalArmOptions(),
    getEvalSetConfig(setId),
    getTranslations("Evaluations.detail"),
  ]);
  const judgeModels = completionModels.map((m) => ({ id: m.id, name: m.name }));

  // The origin grant's owning service — the set's results speak for that
  // service, so the config card names it next to the technical grant.
  const originService = config?.originGrant
    ? await (async () => {
        const map = await mapServicesByGrantIds([config.originGrant!.id]);
        const owner = map.get(config.originGrant!.id);
        return owner
          ? { id: owner.id, slug: owner.slug, name: owner.name, archived: owner.archived }
          : null;
      })()
    : null;

  // kind → localized title map for the question cards' expected-tool badges
  // (full catalog, so badges stay labeled even if the grant later narrows).
  const locale = (await getLocale()) as AppLocale;
  const toolTitles = Object.fromEntries(
    [...KNOWLEDGE_TOOL_KINDS].map((kind) => [kind, defaultToolTitle(kind, locale) ?? kind]),
  );

  const questionViews: QuestionView[] = questions.map((q) => ({
    id: q.id,
    query: q.query,
    expectedSourceIds: q.expectedSourceIds,
    expectedSources: q.expectedSources,
    referenceAnswer: q.referenceAnswer,
    expectedTools: q.expectedTools,
    noToolExpected: q.noToolExpected,
    recipeId: q.recipeId,
    recipeArgs: q.recipeArgs,
  }));

  // Retrieval metrics (P@k / MRR / nDCG) are only meaningful for questions with
  // an expected-source facit — surface incompleteness before a run is attempted.
  const missingExpected = questionViews.filter((q) => q.expectedSourceIds.length === 0).length;

  const costs = await evalRunCosts(runs.map((r) => r.id));
  const runViews: RunView[] = runs.map((r) => ({
    id: r.id,
    status: r.status,
    toolA: r.armA.tool,
    toolB: r.armB?.tool ?? null,
    hasJudge: r.judgeCompletionModelId != null,
    summary: r.summary,
    cost: costs.get(r.id) ?? null,
    error: r.error,
    createdAt: r.createdAt.toISOString(),
  }));

  return (
    <div>
      <PageHeader
        backHref="/evaluations"
        backLabel={t("backLabel")}
        title={<EvalSetTitleEditor setId={set.id} name={set.name} />}
        subtitle={set.description ?? undefined}
      />

      {config ? (
        <Card className="mb-5 grid gap-3 px-4 py-3.5 sm:grid-cols-2">
          <ConfigItem label={t("config.collections")}>
            {config.collections.length === 0 ? (
              <span className="text-warning text-[12px]">{t("config.noCollections")}</span>
            ) : (
              <div className="flex flex-wrap gap-1">
                {config.collections.map((c) => (
                  <Badge key={c.id} variant="soft" className="text-[10px]">
                    {c.name}
                  </Badge>
                ))}
              </div>
            )}
          </ConfigItem>
          <ConfigItem label={t("config.model")}>
            <span className="text-foreground text-[12px]">{config.modelName ?? "—"}</span>
          </ConfigItem>
          <ConfigItem label={t("config.grant")}>
            {config.originGrant ? (
              <span className="flex flex-wrap items-center gap-1.5">
                <Link
                  href={`/api-keys/${config.originGrant.id}`}
                  className="text-foreground hover:text-brand text-[12px] underline-offset-4 hover:underline"
                >
                  {config.originGrant.name}
                </Link>
                {originService ? <ServiceChip service={originService} anchor="quality" /> : null}
              </span>
            ) : (
              <span className="text-muted-foreground text-[12px]">{t("config.noGrant")}</span>
            )}
          </ConfigItem>
          <ConfigItem label={t("config.grain")}>
            <Badge variant="outline" className="font-mono text-[10px]">
              {t(`config.grainValue.${set.matchGrain}`)}
            </Badge>
          </ConfigItem>
        </Card>
      ) : null}

      {missingExpected > 0 ? (
        <Callout
          variant="warning"
          icon={<AlertTriangle />}
          title={t("readiness.incomplete", { count: missingExpected })}
          className="mb-5"
        >
          <Link
            href={`/evaluations/${setId}?tab=questions`}
            className="text-warning inline-flex items-center gap-1 font-medium underline-offset-4 hover:underline"
          >
            {t("readiness.fix")}
            <ArrowRight className="size-3.5" aria-hidden />
          </Link>
        </Callout>
      ) : null}

      <EvalSetTabs
        initialTab={initialTab}
        questionsLabel={t("tabs.questions", { count: questionViews.length })}
        runsLabel={t("tabs.runs", { count: runViews.length })}
        questions={
          <QuestionsPanel
            setId={setId}
            matchGrain={set.matchGrain}
            questions={questionViews}
            originGrant={config?.originGrant ?? null}
            toolTitles={toolTitles}
          />
        }
        runs={
          <RunsPanel
            setId={setId}
            canRun={questionViews.length > 0}
            incompleteFacitCount={missingExpected}
            questionCount={questionViews.length}
            runs={runViews}
            judgeModels={judgeModels}
            armOptions={armOptions}
            defaultGrantId={set.originGrantId}
          />
        }
      />
    </div>
  );
}

function ConfigItem({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid gap-1">
      <span className="text-muted-foreground text-[10px] tracking-wide uppercase">{label}</span>
      {children}
    </div>
  );
}

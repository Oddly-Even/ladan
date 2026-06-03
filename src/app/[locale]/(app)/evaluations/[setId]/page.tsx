import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations } from "next-intl/server";

import { PageHeader } from "@/components/ui/page-header";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { requireCan } from "@/lib/auth/authz";
import { getEvalSet, listQuestions, listRuns } from "@/lib/eval/store";
import { QuestionsPanel, type QuestionView } from "./_components/questions-panel";
import { RunsPanel, type RunView } from "./_components/runs-panel";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ setId: string }>;
}): Promise<Metadata> {
  const { setId } = await params;
  const set = await getEvalSet(setId);
  return { title: set?.name ?? "Evaluation" };
}

export default async function EvalSetPage({ params }: { params: Promise<{ setId: string }> }) {
  await requireCan("manage", "Evaluation");
  const { setId } = await params;
  const set = await getEvalSet(setId);
  if (!set) notFound();

  const [questions, runs, t] = await Promise.all([
    listQuestions(setId),
    listRuns(setId),
    getTranslations("Evaluations.detail"),
  ]);

  const questionViews: QuestionView[] = questions.map((q) => ({
    id: q.id,
    query: q.query,
    expectedSourceIds: q.expectedSourceIds,
    expectedSources: q.expectedSources,
  }));

  const runViews: RunView[] = runs.map((r) => ({
    id: r.id,
    status: r.status,
    hasB: r.configB != null,
    hasJudge: r.judgeCompletionModelId != null,
    summary: r.summary,
    createdAt: r.createdAt.toISOString(),
  }));

  return (
    <div>
      <PageHeader
        backHref="/evaluations"
        backLabel={t("backLabel")}
        title={set.name}
        subtitle={set.description ?? undefined}
      />

      <Tabs defaultValue="questions">
        <TabsList>
          <TabsTrigger value="questions">
            {t("tabs.questions", { count: questionViews.length })}
          </TabsTrigger>
          <TabsTrigger value="runs">{t("tabs.runs", { count: runViews.length })}</TabsTrigger>
        </TabsList>
        <TabsContent value="questions" className="pt-4">
          <QuestionsPanel setId={setId} matchGrain={set.matchGrain} questions={questionViews} />
        </TabsContent>
        <TabsContent value="runs" className="pt-4">
          <RunsPanel setId={setId} canRun={questionViews.length > 0} runs={runViews} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

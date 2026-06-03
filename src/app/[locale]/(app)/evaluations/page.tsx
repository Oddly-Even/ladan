import type { Metadata } from "next";
import { FlaskConical } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { EmptyState } from "@/components/ui/empty-state";
import { PageHeader } from "@/components/ui/page-header";
import { requireCan } from "@/lib/auth/authz";
import { listCollectionOptions, listEvalSets } from "@/lib/eval/store";
import { NewEvalSetDialog } from "./new-eval-set-dialog";
import { EvalSetsTable, type EvalSetRowView } from "./eval-sets-table";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Evaluations.index");
  return { title: t("metaTitle") };
}

export default async function EvaluationsPage() {
  await requireCan("manage", "Evaluation");
  const [sets, collections, t] = await Promise.all([
    listEvalSets(),
    listCollectionOptions(),
    getTranslations("Evaluations.index"),
  ]);

  const rows: EvalSetRowView[] = sets.map((s) => ({
    id: s.id,
    name: s.name,
    collectionName: s.collectionName,
    matchGrain: s.matchGrain,
    questionCount: s.questionCount,
    runCount: s.runCount,
    createdAt: s.createdAt.toISOString(),
  }));

  return (
    <div>
      <PageHeader
        title={t("title")}
        subtitle={t("subtitle")}
        action={<NewEvalSetDialog collections={collections} openButtonLabel={t("newSet")} />}
      />

      {rows.length === 0 ? (
        <EmptyState
          icon={<FlaskConical className="size-5" strokeWidth={1.5} />}
          title={t("emptyTitle")}
          description={t("emptyDescription")}
        />
      ) : (
        <EvalSetsTable rows={rows} />
      )}
    </div>
  );
}

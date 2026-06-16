import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { loadRecipesAction } from "@/app/actions/recipes";
import { loadGoalExamplesAction } from "@/app/actions/goal-settings";
import { PageHeader } from "@/components/ui/page-header";
import { RecipesEditor } from "./_components/recipes-editor";
import { GoalExamplesEditor } from "./_components/goal-examples-editor";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Prompts");
  return { title: t("metaTitle") };
}

export default async function PromptsPage() {
  await requireCan("manage", "McpServer");
  const t = await getTranslations("Prompts");
  const tGoal = await getTranslations("GoalExamples");
  const [recipes, goalExamples] = await Promise.all([
    loadRecipesAction(),
    loadGoalExamplesAction(),
  ]);

  return (
    <div className="grid gap-10">
      <div>
        <PageHeader title={t("title")} subtitle={t("subtitle")} />
        <RecipesEditor
          effective={recipes.effective}
          customized={recipes.overrides != null}
          gateToolKinds={recipes.gateToolKinds}
        />
      </div>
      <div className="border-border border-t pt-8">
        <PageHeader title={tGoal("title")} subtitle={tGoal("subtitle")} />
        <GoalExamplesEditor
          effective={goalExamples.effective}
          customized={goalExamples.customized}
        />
      </div>
    </div>
  );
}

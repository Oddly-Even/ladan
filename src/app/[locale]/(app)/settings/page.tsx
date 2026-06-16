import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { loadGoalExamplesAction } from "@/app/actions/goal-settings";
import { PageHeader } from "@/components/ui/page-header";
import { GoalExamplesEditor } from "./_components/goal-examples-editor";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Settings");
  return { title: t("metaTitle") };
}

/**
 * Instance-wide settings hub. A sectioned page (one section today: the goal-funnel
 * example chips) that is the intuitive home for deployment-wide customization, so
 * operators don't hunt for it on a domain page. New instance settings slot in as
 * additional sections. Gated on `manage McpServer` for now (the only section's
 * command authz); broaden when sections with other subjects are added.
 */
export default async function SettingsPage() {
  await requireCan("manage", "McpServer");
  const t = await getTranslations("Settings");
  const tGoal = await getTranslations("GoalExamples");
  const goalExamples = await loadGoalExamplesAction();

  return (
    <div className="grid gap-8">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      <section className="grid gap-4">
        <div className="grid gap-1">
          <h2 className="font-heading text-base font-semibold">{tGoal("title")}</h2>
          <p className="text-muted-foreground text-sm">{tGoal("subtitle")}</p>
        </div>
        <GoalExamplesEditor
          effective={goalExamples.effective}
          customized={goalExamples.customized}
        />
      </section>
    </div>
  );
}

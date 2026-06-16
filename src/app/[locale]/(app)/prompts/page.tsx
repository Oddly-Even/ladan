import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { loadRecipesAction } from "@/app/actions/recipes";
import { PageHeader } from "@/components/ui/page-header";
import { RecipesEditor } from "./_components/recipes-editor";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Prompts");
  return { title: t("metaTitle") };
}

export default async function PromptsPage() {
  await requireCan("manage", "McpServer");
  const t = await getTranslations("Prompts");
  const { effective, overrides, gateToolKinds } = await loadRecipesAction();

  return (
    <div>
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      <RecipesEditor
        effective={effective}
        customized={overrides != null}
        gateToolKinds={gateToolKinds}
      />
    </div>
  );
}

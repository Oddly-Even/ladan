import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { loadOpenWebUiContentAction } from "@/app/actions/openwebui";
import { PageHeader } from "@/components/ui/page-header";
import { ContentEditor } from "../_components/content-editor";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("OpenWebUI.content");
  return { title: t("metaTitle") };
}

export default async function OpenWebUiContentPage() {
  await requireCan("manage", "McpServer");
  const t = await getTranslations("OpenWebUI.content");
  const { effective, overrides } = await loadOpenWebUiContentAction();

  return (
    <div>
      <PageHeader
        backHref="/integrations/openwebui"
        backLabel={t("backLabel")}
        title={t("title")}
        subtitle={t("subtitle")}
      />
      <ContentEditor effective={effective} overrides={overrides} />
    </div>
  );
}

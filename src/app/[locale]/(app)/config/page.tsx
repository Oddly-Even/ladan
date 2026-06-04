import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { PageHeader } from "@/components/ui/page-header";
import { ConfigClient } from "./config-client";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Config.page");
  return { title: t("metaTitle") };
}

export default async function ConfigPage() {
  await requireCan("manage", "McpServer");
  const t = await getTranslations("Config");
  return (
    <div>
      <PageHeader title={t("page.title")} subtitle={t("page.subtitle")} />
      <ConfigClient />
    </div>
  );
}

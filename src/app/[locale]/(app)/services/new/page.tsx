import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { PageHeader } from "@/components/ui/page-header";
import { PurposeForm } from "./purpose-form";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Services");
  return { title: t("builder.newMetaTitle") };
}

/**
 * /services/new — the builder's first step, a full page (not a modal). The
 * moment Purpose is valid the service persists as a draft and the journey
 * continues under /services/[slug]/setup, so nothing is ever lost to a
 * closed dialog.
 */
export default async function NewServicePage() {
  const user = await requireCan("create", "Service");
  const t = await getTranslations("Services");
  return (
    <div className="mx-auto grid w-full max-w-2xl gap-7">
      <PageHeader
        backHref="/services"
        backLabel={t("title")}
        eyebrow={t("builder.eyebrow")}
        title={t("builder.newTitle")}
        subtitle={t("builder.newLede")}
      />
      <PurposeForm ownerUserId={user.id} ownerName={user.displayName} />
    </div>
  );
}

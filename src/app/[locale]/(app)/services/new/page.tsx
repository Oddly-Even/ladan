import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { PageHeader } from "@/components/ui/page-header";
import { listServicePresets } from "@/lib/services/presets";
import { missingRuntimePrerequisites } from "@/lib/services/runtime-prereqs";
import { PresetCards, type PresetCard } from "./preset-cards";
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
  // Resolve each preset's unmet deployment models once, server-side, so a
  // preset that cannot publish says so on the card rather than at the gate.
  const presets: PresetCard[] = await Promise.all(
    listServicePresets().map(async (preset) => ({
      id: preset.id,
      missingPrerequisites: await missingRuntimePrerequisites(preset.capabilities),
    })),
  );
  return (
    <div className="mx-auto grid w-full max-w-2xl gap-7">
      <PageHeader
        backHref="/services"
        backLabel={t("title")}
        eyebrow={t("builder.eyebrow")}
        title={t("builder.newTitle")}
        subtitle={t("builder.newLede")}
      />
      <PresetCards presets={presets} ownerUserId={user.id} />
      <div className="flex items-center gap-3">
        <span className="border-border-subtle h-px flex-1 border-t" aria-hidden />
        <span className="text-muted-foreground font-mono text-[10.5px] tracking-[0.08em] uppercase">
          {t("builder.presets.orBuildFromScratch")}
        </span>
        <span className="border-border-subtle h-px flex-1 border-t" aria-hidden />
      </div>
      <PurposeForm ownerUserId={user.id} ownerName={user.displayName} />
    </div>
  );
}

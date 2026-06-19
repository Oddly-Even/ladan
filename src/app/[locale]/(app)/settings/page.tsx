import type { Metadata } from "next";
import { getTranslations } from "next-intl/server";

import { requireCan } from "@/lib/auth/authz";
import { loadConfig } from "@/lib/config";
import { loadGoalExamplesAction } from "@/app/actions/goal-settings";
import { loadInstanceSettingsAction } from "@/app/actions/instance-settings";
import { PageHeader } from "@/components/ui/page-header";
import { SettingsTabs } from "./_components/settings-tabs";
import { asSettingsSection } from "./_components/sections";
import { GeneralSection } from "./_components/sections/general-section";
import { BuildWizardSection } from "./_components/sections/build-wizard-section";
import { BrandingSection } from "./_components/sections/branding-section";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Settings");
  return { title: t("metaTitle") };
}

/** The deployment's public host, shown as the read-only "Adress" field. */
function instanceHost(): string {
  try {
    return new URL(loadConfig().PUBLIC_BASE_URL).host;
  } catch {
    return loadConfig().PUBLIC_BASE_URL;
  }
}

/**
 * Instance-wide settings hub. A `PageHeader` over top tabs — Allmänt (identity +
 * data residency), Bygg-guiden (wizard examples), Märke (branding). The active
 * tab comes from `?s=` so a save's refresh keeps the operator in place. Gated on
 * `manage McpServer` (the section commands' authz).
 */
export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ s?: string }>;
}) {
  await requireCan("manage", "McpServer");
  const t = await getTranslations("Settings");
  const { s } = await searchParams;
  const active = asSettingsSection(s);

  const [goalExamples, settings] = await Promise.all([
    loadGoalExamplesAction(),
    loadInstanceSettingsAction(),
  ]);

  return (
    <div className="grid gap-8">
      <PageHeader title={t("title")} subtitle={t("subtitle")} />
      <SettingsTabs
        initialSection={active}
        general={<GeneralSection settings={settings} address={instanceHost()} />}
        build={
          <BuildWizardSection
            effective={goalExamples.effective}
            customized={goalExamples.customized}
            defaults={goalExamples.defaults}
          />
        }
        branding={<BrandingSection settings={settings} />}
      />
    </div>
  );
}

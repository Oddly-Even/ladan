"use client";

import { type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { UrlSyncedTabs } from "@/components/ui/url-synced-tabs";
import type { SettingsSection } from "./sections";

/**
 * Top tabs for the instance-settings hub — General and Branding. The active
 * section lives in `?s=` so a save's refresh and shared links keep the operator
 * in place; every panel is kept mounted, so an unsaved edit + its sticky save
 * bar survive a tab switch.
 */
export function SettingsTabs({
  initialSection,
  general,
  branding,
  sources,
}: {
  initialSection: SettingsSection;
  general: ReactNode;
  branding: ReactNode;
  sources: ReactNode;
}) {
  const t = useTranslations("Settings");
  return (
    <UrlSyncedTabs
      param="s"
      initialValue={initialSection}
      tabs={[
        { value: "allmant", label: t("nav.allmant"), panel: general },
        { value: "marke", label: t("nav.marke"), panel: branding },
        { value: "kallor", label: t("nav.kallor"), panel: sources },
      ]}
    />
  );
}

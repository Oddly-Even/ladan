"use client";

import { type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { UrlSyncedTabs } from "@/components/ui/url-synced-tabs";
import type { ApiKeyDetailTab } from "./api-key-detail-tabs-meta";

/**
 * URL-synced tabs for the grant detail page. The shared `UrlSyncedTabs` keeps
 * the active tab in `?tab=` (refresh / shared links land on the same tab) and
 * keeps every panel mounted, so the Access form keeps unsaved edits and the
 * playground keeps its chat/session state.
 */
export function ApiKeyDetailTabs({
  initialTab,
  connect,
  access,
  tools,
  settings,
}: {
  initialTab: ApiKeyDetailTab;
  connect: ReactNode;
  access: ReactNode;
  tools: ReactNode;
  settings: ReactNode;
}) {
  const t = useTranslations("ApiKeys.tabs");
  return (
    <UrlSyncedTabs
      initialValue={initialTab}
      tabs={[
        { value: "connect", label: t("connect"), panel: connect },
        { value: "access", label: t("access"), panel: access },
        { value: "tools", label: t("tools"), panel: tools },
        { value: "settings", label: t("settings"), panel: settings },
      ]}
    />
  );
}

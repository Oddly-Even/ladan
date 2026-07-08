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
  topSlot,
  connect,
  access,
  quality,
  economy,
  tools,
  sessions,
  settings,
}: {
  initialTab: ApiKeyDetailTab;
  /** Rendered above the tab list (the reach strip); gets `useTabSwitch()` access. */
  topSlot?: ReactNode;
  connect: ReactNode;
  access: ReactNode;
  quality: ReactNode;
  economy: ReactNode;
  tools: ReactNode;
  /** Null when the session viewer is disabled or the operator can't read the audit log. */
  sessions: ReactNode | null;
  settings: ReactNode;
}) {
  const t = useTranslations("ApiKeys.tabs");
  return (
    <UrlSyncedTabs
      initialValue={initialTab}
      topSlot={topSlot}
      tabs={[
        { value: "connect", label: t("connect"), panel: connect },
        { value: "access", label: t("access"), panel: access },
        { value: "quality", label: t("quality"), panel: quality },
        { value: "economy", label: t("economy"), panel: economy },
        { value: "tools", label: t("tools"), panel: tools },
        ...(sessions !== null
          ? [{ value: "sessions", label: t("sessions"), panel: sessions }]
          : []),
        { value: "settings", label: t("settings"), panel: settings },
      ]}
    />
  );
}

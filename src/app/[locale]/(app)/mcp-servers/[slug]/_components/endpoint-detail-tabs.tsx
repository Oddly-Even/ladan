"use client";

import { type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { UrlSyncedTabs } from "@/components/ui/url-synced-tabs";
import type { EndpointDetailTab } from "./endpoint-detail-tabs-meta";

/**
 * URL-synced tabs for the endpoint detail page. The shared `UrlSyncedTabs` keeps
 * the active tab in `?tab=` (refresh / shared links land on the same tab) and
 * keeps every panel mounted, so the config form keeps unsaved edits and the
 * playground keeps its chat/session state. Uses the pill (`default`) variant.
 */
export function EndpointDetailTabs({
  initialTab,
  connect,
  configuration,
  tools,
  usage,
}: {
  initialTab: EndpointDetailTab;
  connect: ReactNode;
  configuration: ReactNode;
  tools: ReactNode;
  usage: ReactNode;
}) {
  const t = useTranslations("McpServers.detail.tabs");
  return (
    <UrlSyncedTabs
      variant="default"
      initialValue={initialTab}
      tabs={[
        { value: "connect", label: t("connect"), panel: connect },
        { value: "configuration", label: t("configuration"), panel: configuration },
        { value: "tools", label: t("tools"), panel: tools },
        { value: "usage", label: t("usage"), panel: usage },
      ]}
    />
  );
}

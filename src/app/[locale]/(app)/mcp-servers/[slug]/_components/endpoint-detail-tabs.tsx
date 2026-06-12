"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { EndpointDetailTab } from "./endpoint-detail-tabs-meta";

/**
 * URL-synced tabs for the endpoint detail page. Mirrors the grant detail tabs:
 * the active tab lives in `?tab=` so a refresh or shared link lands on the same
 * tab; the server reads the param for the initial value and switching updates
 * the URL via `history.replaceState` (no navigation, no refetch).
 *
 * Every panel is `keepMounted`, so flipping tabs never unmounts a panel — the
 * config form keeps unsaved edits and the playground keeps its chat/session
 * state. Inactive panels are hidden, not destroyed.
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
  const [tab, setTab] = useState<EndpointDetailTab>(initialTab);

  function onChange(value: EndpointDetailTab) {
    setTab(value);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", value);
    window.history.replaceState(null, "", url.toString());
  }

  return (
    <Tabs value={tab} onValueChange={(v) => v && onChange(v as EndpointDetailTab)}>
      <TabsList>
        <TabsTrigger value="connect">{t("connect")}</TabsTrigger>
        <TabsTrigger value="configuration">{t("configuration")}</TabsTrigger>
        <TabsTrigger value="tools">{t("tools")}</TabsTrigger>
        <TabsTrigger value="usage">{t("usage")}</TabsTrigger>
      </TabsList>
      <TabsContent value="connect" keepMounted className="pt-4">
        {connect}
      </TabsContent>
      <TabsContent value="configuration" keepMounted className="pt-4">
        {configuration}
      </TabsContent>
      <TabsContent value="tools" keepMounted className="pt-4">
        {tools}
      </TabsContent>
      <TabsContent value="usage" keepMounted className="pt-4">
        {usage}
      </TabsContent>
    </Tabs>
  );
}

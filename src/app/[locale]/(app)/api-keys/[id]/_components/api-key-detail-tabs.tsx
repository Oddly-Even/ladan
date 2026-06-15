"use client";

import { useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { ApiKeyDetailTab } from "./api-key-detail-tabs-meta";

/**
 * URL-synced tabs for the grant detail page. Mirrors the evaluations set tabs:
 * the active tab lives in `?tab=` so a refresh or shared link lands on the same
 * tab; the server reads the param for the initial value and switching updates
 * the URL via `history.replaceState` (no navigation, no refetch).
 *
 * Every panel is `keepMounted`, so flipping tabs never unmounts a panel — the
 * Access form keeps unsaved edits and the playground keeps its chat/session
 * state. Inactive panels are hidden, not destroyed.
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
  const [tab, setTab] = useState<ApiKeyDetailTab>(initialTab);

  function onChange(value: ApiKeyDetailTab) {
    setTab(value);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", value);
    window.history.replaceState(null, "", url.toString());
  }

  return (
    <Tabs value={tab} onValueChange={(v) => v && onChange(v as ApiKeyDetailTab)}>
      <TabsList
        variant="line"
        className="border-border h-auto w-full justify-start gap-1 border-b p-0"
      >
        <TabsTrigger
          value="connect"
          className="flex-none px-[15px] py-2.5 text-[14px] font-semibold"
        >
          {t("connect")}
        </TabsTrigger>
        <TabsTrigger
          value="access"
          className="flex-none px-[15px] py-2.5 text-[14px] font-semibold"
        >
          {t("access")}
        </TabsTrigger>
        <TabsTrigger value="tools" className="flex-none px-[15px] py-2.5 text-[14px] font-semibold">
          {t("tools")}
        </TabsTrigger>
        <TabsTrigger
          value="settings"
          className="flex-none px-[15px] py-2.5 text-[14px] font-semibold"
        >
          {t("settings")}
        </TabsTrigger>
      </TabsList>
      <TabsContent value="connect" keepMounted className="pt-4">
        {connect}
      </TabsContent>
      <TabsContent value="access" keepMounted className="pt-4">
        {access}
      </TabsContent>
      <TabsContent value="tools" keepMounted className="pt-4">
        {tools}
      </TabsContent>
      <TabsContent value="settings" keepMounted className="pt-4">
        {settings}
      </TabsContent>
    </Tabs>
  );
}

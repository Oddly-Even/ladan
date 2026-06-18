"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { type SourceDetailTab } from "./source-detail-tabs-meta";

/**
 * Lets descendants of the tab tree switch tabs without a navigation/refetch —
 * used by the "Ändra" affordances on the Översikt tech tiles to jump to
 * Inställningar. Available because the panel content is rendered inside the
 * provider below.
 */
const SetSourceTabContext = createContext<((tab: SourceDetailTab) => void) | null>(null);

/**
 * URL-synced tabs for the web-source detail page. Mirrors the grant detail
 * tabs: the active tab lives in `?tab=` so a refresh or shared link lands on
 * the same tab; the server reads the param for the initial value and switching
 * updates the URL via `history.replaceState` (no navigation, no refetch).
 *
 * Every panel is `keepMounted`, so flipping tabs never unmounts a panel — the
 * settings form keeps unsaved edits and the indexed-pages table keeps its
 * dialogs/preview state. Inactive panels are hidden, not destroyed.
 */
export function SourceDetailTabs({
  initialTab,
  pagesCount,
  overview,
  pages,
  settings,
}: {
  initialTab: SourceDetailTab;
  pagesCount: string;
  overview: ReactNode;
  pages: ReactNode;
  settings: ReactNode;
}) {
  const t = useTranslations("Sources.detail.tabs");
  const [tab, setTab] = useState<SourceDetailTab>(initialTab);

  const onChange = useCallback((value: SourceDetailTab) => {
    setTab(value);
    const url = new URL(window.location.href);
    url.searchParams.set("tab", value);
    window.history.replaceState(null, "", url.toString());
  }, []);

  const triggerClass = "flex-none px-[15px] py-2.5 text-[14px] font-semibold";

  return (
    <SetSourceTabContext.Provider value={onChange}>
      <Tabs value={tab} onValueChange={(v) => v && onChange(v as SourceDetailTab)}>
        <TabsList
          variant="line"
          className="border-border h-auto w-full justify-start gap-1 border-b p-0"
        >
          <TabsTrigger value="overview" className={triggerClass}>
            {t("overview")}
          </TabsTrigger>
          <TabsTrigger value="pages" className={triggerClass}>
            {t("pages")}
            <Badge variant="secondary" className="ml-2 font-mono text-[11px] tabular-nums">
              {pagesCount}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="settings" className={triggerClass}>
            {t("settings")}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="overview" keepMounted className="pt-5">
          {overview}
        </TabsContent>
        <TabsContent value="pages" keepMounted className="pt-5">
          {pages}
        </TabsContent>
        <TabsContent value="settings" keepMounted className="pt-5">
          {settings}
        </TabsContent>
      </Tabs>
    </SetSourceTabContext.Provider>
  );
}

/**
 * A text link that switches the detail page to another tab in place. No-ops
 * gracefully if rendered outside the tab tree.
 */
export function SourceTabLink({
  tab,
  className,
  children,
}: {
  tab: SourceDetailTab;
  className?: string;
  children: ReactNode;
}) {
  const setTab = useContext(SetSourceTabContext);
  return (
    <button
      type="button"
      onClick={() => setTab?.(tab)}
      className={cn(
        "text-brand text-[13px] font-medium transition-colors hover:underline",
        className,
      )}
    >
      {children}
    </button>
  );
}

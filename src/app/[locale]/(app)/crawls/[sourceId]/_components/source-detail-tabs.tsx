"use client";

import { type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { UrlSyncedTabs, useTabSwitch } from "@/components/ui/url-synced-tabs";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { type SourceDetailTab } from "./source-detail-tabs-meta";

/**
 * URL-synced tabs for the web-source detail page. The shared `UrlSyncedTabs`
 * keeps the active tab in `?tab=` (refresh / shared links land on the same tab)
 * and keeps every panel mounted, so the settings form keeps unsaved edits and
 * the indexed-pages table keeps its dialogs/preview state.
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
  return (
    <UrlSyncedTabs
      initialValue={initialTab}
      panelClassName="pt-5"
      tabs={[
        { value: "overview", label: t("overview"), panel: overview },
        {
          value: "pages",
          label: (
            <>
              {t("pages")}
              <Badge variant="secondary" className="ml-2 font-mono text-[11px] tabular-nums">
                {pagesCount}
              </Badge>
            </>
          ),
          panel: pages,
        },
        { value: "settings", label: t("settings"), panel: settings },
      ]}
    />
  );
}

/**
 * A text link that switches the detail page to another tab in place — used by
 * the "Ändra" affordances on the Översikt tech tiles to jump to Inställningar.
 * No-ops gracefully if rendered outside the tab tree.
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
  const setTab = useTabSwitch();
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

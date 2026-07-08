"use client";

import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";

/**
 * Shared composition over the `tabs.tsx` primitive for the console's URL-synced
 * top-tab pages (grant / web-source / endpoint detail pages, the settings hub).
 *
 * The active tab lives in a URL search param (`param`, default `tab`) so a
 * refresh or shared link lands on the same tab: the server reads the param for
 * the initial value and switching updates the URL via `history.replaceState`
 * (no navigation, no refetch). Every panel is `keepMounted`, so flipping tabs
 * never unmounts a panel — forms keep unsaved edits and playgrounds keep their
 * chat/session state. Inactive panels are hidden, not destroyed.
 *
 * Pass already-translated `label`s; the component is i18n-agnostic.
 */

const TabSwitchContext = createContext<((value: string) => void) | null>(null);

/**
 * Switch tabs from anywhere inside a `UrlSyncedTabs` subtree without
 * prop-drilling (e.g. an "Ändra" link on an overview tile that jumps to the
 * settings tab). Returns `null` when used outside a tab tree, so callers should
 * no-op gracefully.
 */
export function useTabSwitch(): ((value: string) => void) | null {
  return useContext(TabSwitchContext);
}

export type UrlSyncedTab = {
  value: string;
  label: ReactNode;
  panel: ReactNode;
  /** Per-tab trigger class override, merged after the variant preset. */
  triggerClassName?: string;
};

/** The `line` variant's full-width bordered list + compact trigger preset. */
const LINE_LIST_CLASS = "border-border h-auto w-full justify-start gap-1 border-b p-0";
const LINE_TRIGGER_CLASS = "flex-none px-[15px] py-2.5 text-[14px] font-semibold";

export function UrlSyncedTabs({
  tabs,
  initialValue,
  param = "tab",
  variant = "line",
  panelClassName = "pt-4",
  className,
  topSlot,
}: {
  tabs: UrlSyncedTab[];
  initialValue: string;
  /** URL search param the active tab is mirrored into. */
  param?: string;
  variant?: "default" | "line";
  /** Class applied to every panel (e.g. `pt-5` for roomier pages). */
  panelClassName?: string;
  className?: string;
  /**
   * Rendered above the tab list, INSIDE the `TabSwitchContext` provider — so a
   * summary strip can offer "edit under tab X" links via `useTabSwitch()`.
   */
  topSlot?: ReactNode;
}) {
  const [value, setValue] = useState(initialValue);

  const onChange = useCallback(
    (next: string) => {
      setValue(next);
      const url = new URL(window.location.href);
      url.searchParams.set(param, next);
      window.history.replaceState(null, "", url.toString());
    },
    [param],
  );

  const isLine = variant === "line";

  return (
    <TabSwitchContext.Provider value={onChange}>
      <Tabs value={value} onValueChange={(v) => v && onChange(v as string)} className={className}>
        {topSlot}
        <TabsList variant={variant} className={isLine ? LINE_LIST_CLASS : undefined}>
          {tabs.map((tab) => (
            <TabsTrigger
              key={tab.value}
              value={tab.value}
              className={cn(isLine && LINE_TRIGGER_CLASS, tab.triggerClassName)}
            >
              {tab.label}
            </TabsTrigger>
          ))}
        </TabsList>
        {tabs.map((tab) => (
          <TabsContent key={tab.value} value={tab.value} keepMounted className={panelClassName}>
            {tab.panel}
          </TabsContent>
        ))}
      </Tabs>
    </TabSwitchContext.Provider>
  );
}

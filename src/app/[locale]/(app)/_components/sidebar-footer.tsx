"use client";

import { useSyncExternalStore } from "react";
import { useTranslations } from "next-intl";
import { LogoutButton } from "../logout-button";
import { ThemeSwitch } from "./theme-switch";
import { LanguageSwitch } from "./language-switch";

const NO_SUBSCRIBE = () => () => {};
const getMacSnapshot = () => /Mac|iPhone|iPod|iPad/i.test(navigator.platform);
const getMacServerSnapshot = () => true;

/**
 * Sidebar bottom region. The `⌘K` row dispatches a synthetic keydown so the
 * CommandPalette (mounted in (app)/layout.tsx) opens — palette ownership stays
 * in one place, this is just an alternative trigger surface.
 */
export function SidebarFooter() {
  const t = useTranslations("Sidebar.footer");
  // Display the right modifier glyph. SSR returns ⌘; the client snapshot reads
  // navigator.platform on mount. CommandPalette's keydown listener accepts
  // both metaKey and ctrlKey regardless of glyph shown.
  const mac = useSyncExternalStore(NO_SUBSCRIBE, getMacSnapshot, getMacServerSnapshot);

  function openPalette() {
    const event = new KeyboardEvent("keydown", { key: "k", metaKey: mac, ctrlKey: !mac });
    window.dispatchEvent(event);
  }

  return (
    <div className="mt-auto grid gap-1 px-4 pb-4">
      <button
        type="button"
        onClick={openPalette}
        className="border-border-subtle bg-surface-1 text-muted-foreground hover:bg-surface-2 hover:text-foreground flex items-center justify-between rounded-md border px-2 py-1.5 text-[11px] transition-colors duration-150 ease-[var(--ease-out-quart)]"
      >
        <span>{t("quickNav")}</span>
        <kbd className="font-mono text-[10px] tracking-tight">{mac ? "⌘K" : "Ctrl K"}</kbd>
      </button>
      <ThemeSwitch />
      <LanguageSwitch />
      <LogoutButton />
    </div>
  );
}

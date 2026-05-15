"use client";

import { useSyncExternalStore } from "react";
import { LogoutButton } from "../logout-button";

const NO_SUBSCRIBE = () => () => {};
const getMacSnapshot = () => /Mac|iPhone|iPod|iPad/i.test(navigator.platform);
const getMacServerSnapshot = () => true;

/**
 * Sidebar bottom region. The `⌘K` row dispatches a synthetic keydown so the
 * CommandPalette (mounted in (app)/layout.tsx) opens — palette ownership stays
 * in one place, this is just an alternative trigger surface.
 */
export function SidebarFooter() {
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
        className="flex items-center justify-between rounded-md border border-border-subtle bg-surface-1 px-2 py-1.5 text-[11px] text-muted-foreground transition-colors duration-150 ease-[var(--ease-out-quart)] hover:bg-surface-2 hover:text-foreground"
      >
        <span>Quick nav</span>
        <kbd className="font-mono text-[10px] tracking-tight">{mac ? "⌘K" : "Ctrl K"}</kbd>
      </button>
      <LogoutButton />
    </div>
  );
}

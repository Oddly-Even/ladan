"use client";

import { useEffect, useState } from "react";
import { LogoutButton } from "../logout-button";

/**
 * Sidebar bottom region. The `⌘K` row dispatches a synthetic keydown so the
 * CommandPalette (mounted in (app)/layout.tsx) opens — palette ownership stays
 * in one place, this is just an alternative trigger surface.
 */
export function SidebarFooter() {
  const [mac, setMac] = useState(true);

  useEffect(() => {
    // Display the right modifier glyph. Defaults to ⌘ during SSR; corrects on
    // mount. The keyboard shortcut listener in CommandPalette already accepts
    // both metaKey and ctrlKey.
    setMac(/Mac|iPhone|iPod|iPad/i.test(navigator.platform));
  }, []);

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

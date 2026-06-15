"use client";

/**
 * Topbar launcher for the global operator chat. Lives in the sticky header
 * next to the ⌘K search button (mirroring its styling) instead of floating
 * over the page — the old fixed bottom-right pill permanently covered page
 * content under it (table columns, bulk bars). ⌘/Ctrl+J still toggles the
 * chat; that handler lives in the widget. The widget returns focus here when
 * the panel closes, via the context's `launcherRef`.
 */
import { useTranslations } from "next-intl";
import { MessageCircle } from "lucide-react";

import { useGlobalChat } from "./global-chat-context";

export function GlobalChatLauncher({ mac }: { mac: boolean }) {
  const t = useTranslations("GlobalChat");
  const chat = useGlobalChat();
  if (!chat) return null;
  const { open, setOpen, launcherRef } = chat;

  return (
    <button
      ref={launcherRef}
      type="button"
      onClick={() => setOpen(!open)}
      aria-expanded={open}
      aria-label={t("launcherLabel")}
      // Filled like the old floating pill (solid `--primary`, the house CTA
      // color) so the assistant reads as a feature, not another chrome utility
      // — the outline treatment next to the search button made it invisible.
      className="bg-primary text-primary-foreground hover:bg-primary/90 focus-visible:ring-brand-ring inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 font-mono text-[12.5px] transition-colors duration-150 ease-[var(--ease-out-quart)] outline-none focus-visible:ring-2"
    >
      <MessageCircle className="size-3.5" strokeWidth={1.75} />
      <span className="hidden sm:inline">{t("launcherLabel")}</span>
      <kbd className="text-primary-foreground/70 font-mono text-[10px] tracking-tight">
        {mac ? "⌘J" : "Ctrl J"}
      </kbd>
    </button>
  );
}

"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { useRouter } from "@/i18n/navigation";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Library, Server, KeyRound, BookText, ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";

type Entry = {
  /** Translation key under `Sidebar.nav`. */
  labelKey: "collections" | "mcpServers" | "providers" | "apiDocs";
  href: string;
  /** External (non-localized) target. Used for /api-docs. */
  external?: boolean;
  icon: React.ReactNode;
};

const ENTRIES: Entry[] = [
  { labelKey: "collections", href: "/", icon: <Library className="size-4" strokeWidth={1.5} /> },
  {
    labelKey: "mcpServers",
    href: "/mcp-servers",
    icon: <Server className="size-4" strokeWidth={1.5} />,
  },
  {
    labelKey: "providers",
    href: "/providers",
    icon: <KeyRound className="size-4" strokeWidth={1.5} />,
  },
  {
    labelKey: "apiDocs",
    href: "/api-docs",
    external: true,
    icon: <BookText className="size-4" strokeWidth={1.5} />,
  },
];

/**
 * Lightweight ⌘K palette. Substring match against the static route list — no
 * fuzzy lib (4 routes — overkill). Keyboard nav: ↑/↓ to move, Enter to go,
 * Escape to close. Global shortcut ⌘K / Ctrl+K toggles.
 */
export function CommandPalette() {
  const router = useRouter();
  const tNav = useTranslations("Sidebar.nav");
  const t = useTranslations("CommandPalette");
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const filtered = ENTRIES.map((e) => ({ ...e, label: tNav(e.labelKey) })).filter((e) =>
    e.label.toLowerCase().includes(query.trim().toLowerCase()),
  );

  function handleOpenChange(next: boolean) {
    setOpen(next);
    if (!next) {
      setQuery("");
      setActive(0);
    }
  }

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        handleOpenChange(!open);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  function go(entry: { href: string; external?: boolean }) {
    handleOpenChange(false);
    if (entry.external) {
      window.location.assign(entry.href);
    } else {
      router.push(entry.href);
    }
  }

  function onListKeyDown(e: React.KeyboardEvent) {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive((i) => (filtered.length === 0 ? 0 : (i + 1) % filtered.length));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive((i) => (filtered.length === 0 ? 0 : (i - 1 + filtered.length) % filtered.length));
    } else if (e.key === "Enter") {
      e.preventDefault();
      const target = filtered[active];
      if (target) go(target);
    }
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={handleOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop className="data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0 bg-foreground/40 supports-backdrop-filter:bg-foreground/30 fixed inset-0 isolate z-50 duration-150 supports-backdrop-filter:backdrop-blur-sm" />
        <DialogPrimitive.Popup
          className="bg-popover text-popover-foreground ring-foreground/10 data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95 fixed top-[20%] left-1/2 z-50 w-full max-w-md -translate-x-1/2 overflow-hidden rounded-xl shadow-lg ring-1 duration-150 outline-none"
          onKeyDown={onListKeyDown}
        >
          <DialogPrimitive.Title className="sr-only">{t("title")}</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            {t("description")}
          </DialogPrimitive.Description>
          <input
            autoFocus
            placeholder={t("placeholder")}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            className="border-border-subtle placeholder:text-muted-foreground h-11 w-full border-b bg-transparent px-4 text-sm outline-none"
          />
          <ul className="max-h-72 overflow-y-auto p-1">
            {filtered.length === 0 ? (
              <li className="text-muted-foreground px-3 py-6 text-center text-xs">
                {t("noMatches")}
              </li>
            ) : (
              filtered.map((e, i) => (
                <li key={e.href}>
                  <button
                    type="button"
                    onClick={() => go(e)}
                    onMouseEnter={() => setActive(i)}
                    className={cn(
                      "flex w-full items-center gap-2.5 rounded-md px-3 py-2 text-left text-sm transition-colors duration-75 ease-[var(--ease-out-quart)]",
                      i === active ? "bg-brand-muted text-foreground" : "text-muted-foreground",
                    )}
                  >
                    <span className={cn("text-muted-foreground", i === active && "text-brand")}>
                      {e.icon}
                    </span>
                    <span className="flex-1">{e.label}</span>
                    {i === active ? (
                      <ArrowRight className="text-muted-foreground size-3.5" strokeWidth={1.5} />
                    ) : null}
                  </button>
                </li>
              ))
            )}
          </ul>
          <div className="border-border-subtle text-muted-foreground flex items-center justify-between border-t px-3 py-2 text-[11px]">
            <span>
              <kbd className="font-mono">↑↓</kbd> {t("hints.navigate")}{" "}
              <kbd className="font-mono">↵</kbd> {t("hints.select")}
            </span>
            <span>
              <kbd className="font-mono">esc</kbd> {t("hints.close")}
            </span>
          </div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

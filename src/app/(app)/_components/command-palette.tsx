"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog";
import { Library, Server, KeyRound, BookText, ArrowRight } from "lucide-react";
import { cn } from "@/lib/utils";

type Entry = {
  label: string;
  href: string;
  icon: React.ReactNode;
};

const ENTRIES: Entry[] = [
  { label: "Collections", href: "/", icon: <Library className="size-4" strokeWidth={1.5} /> },
  { label: "MCP servers", href: "/mcp-servers", icon: <Server className="size-4" strokeWidth={1.5} /> },
  {
    label: "Providers & models",
    href: "/providers",
    icon: <KeyRound className="size-4" strokeWidth={1.5} />,
  },
  { label: "API docs", href: "/api-docs", icon: <BookText className="size-4" strokeWidth={1.5} /> },
];

/**
 * Lightweight ⌘K palette. Substring match against the static route list — no
 * fuzzy lib (4 routes — overkill). Keyboard nav: ↑/↓ to move, Enter to go,
 * Escape to close. Global shortcut ⌘K / Ctrl+K toggles.
 */
export function CommandPalette() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);

  const filtered = ENTRIES.filter((e) =>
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

  function go(href: string) {
    handleOpenChange(false);
    router.push(href);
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
      if (target) go(target.href);
    }
  }

  return (
    <DialogPrimitive.Root open={open} onOpenChange={handleOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Backdrop
          className="fixed inset-0 isolate z-50 bg-black/10 duration-150 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0"
        />
        <DialogPrimitive.Popup
          className="fixed left-1/2 top-[20%] z-50 w-full max-w-md -translate-x-1/2 overflow-hidden rounded-xl bg-popover text-popover-foreground ring-1 ring-foreground/10 shadow-lg duration-150 outline-none data-open:animate-in data-open:fade-in-0 data-open:zoom-in-95 data-closed:animate-out data-closed:fade-out-0 data-closed:zoom-out-95"
          onKeyDown={onListKeyDown}
        >
          <DialogPrimitive.Title className="sr-only">Quick nav</DialogPrimitive.Title>
          <DialogPrimitive.Description className="sr-only">
            Jump to a section.
          </DialogPrimitive.Description>
          <input
            autoFocus
            placeholder="Jump to…"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            className="h-11 w-full border-b border-border-subtle bg-transparent px-4 text-sm outline-none placeholder:text-muted-foreground"
          />
          <ul className="max-h-72 overflow-y-auto p-1">
            {filtered.length === 0 ? (
              <li className="px-3 py-6 text-center text-xs text-muted-foreground">
                No matches
              </li>
            ) : (
              filtered.map((e, i) => (
                <li key={e.href}>
                  <button
                    type="button"
                    onClick={() => go(e.href)}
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
                      <ArrowRight className="size-3.5 text-muted-foreground" strokeWidth={1.5} />
                    ) : null}
                  </button>
                </li>
              ))
            )}
          </ul>
          <div className="flex items-center justify-between border-t border-border-subtle px-3 py-2 text-[11px] text-muted-foreground">
            <span>
              <kbd className="font-mono">↑↓</kbd> navigate{" "}
              <kbd className="font-mono">↵</kbd> select
            </span>
            <span>
              <kbd className="font-mono">esc</kbd> close
            </span>
          </div>
        </DialogPrimitive.Popup>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

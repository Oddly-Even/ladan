"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import {
  BookText,
  Cpu,
  FlaskConical,
  Globe,
  HeartPulse,
  KeyRound,
  Library,
  LayoutDashboard,
  Server,
  Users,
} from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";

type Entry = {
  /** Translation key under `Sidebar.nav`. */
  labelKey:
    | "dashboard"
    | "collections"
    | "evaluations"
    | "crawls"
    | "health"
    | "mcpServers"
    | "users"
    | "apiKeys"
    | "providers"
    | "apiDocs";
  href: string;
  /** External (non-localized) target. Used for /api-docs. */
  external?: boolean;
  icon: React.ComponentType<{ className?: string; strokeWidth?: number }>;
  /** Section heading: which CommandGroup the entry belongs in. */
  section: "knowledge" | "operations" | "administration" | "reference";
};

const ENTRIES: Entry[] = [
  { labelKey: "dashboard", href: "/", icon: LayoutDashboard, section: "knowledge" },
  { labelKey: "collections", href: "/collections", icon: Library, section: "knowledge" },
  { labelKey: "evaluations", href: "/evaluations", icon: FlaskConical, section: "knowledge" },
  { labelKey: "mcpServers", href: "/mcp-servers", icon: Server, section: "knowledge" },
  { labelKey: "crawls", href: "/crawls", icon: Globe, section: "operations" },
  { labelKey: "health", href: "/health", icon: HeartPulse, section: "operations" },
  { labelKey: "users", href: "/users", icon: Users, section: "administration" },
  { labelKey: "apiKeys", href: "/api-keys", icon: KeyRound, section: "administration" },
  { labelKey: "providers", href: "/providers", icon: Cpu, section: "administration" },
  { labelKey: "apiDocs", href: "/api-docs", external: true, icon: BookText, section: "reference" },
];

/**
 * ⌘K palette. Uses shadcn `Command` (cmdk) for keyboard nav + fuzzy filter.
 * Global shortcut ⌘K / Ctrl+K toggles open. Entries are grouped to match the
 * sidebar's Workspace / Administration / Reference partition.
 */
export function CommandPalette() {
  const router = useRouter();
  const tNav = useTranslations("Sidebar.nav");
  const tGroups = useTranslations("Sidebar.groups");
  const t = useTranslations("CommandPalette");
  const [open, setOpen] = useState(false);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function go(entry: Entry) {
    setOpen(false);
    if (entry.external) {
      window.location.assign(entry.href);
    } else {
      router.push(entry.href);
    }
  }

  const knowledge = ENTRIES.filter((e) => e.section === "knowledge");
  const operations = ENTRIES.filter((e) => e.section === "operations");
  const administration = ENTRIES.filter((e) => e.section === "administration");
  const reference = ENTRIES.filter((e) => e.section === "reference");

  function renderItem(entry: Entry) {
    const label = tNav(entry.labelKey);
    const Icon = entry.icon;
    return (
      <CommandItem key={entry.href} value={`${label} ${entry.labelKey}`} onSelect={() => go(entry)}>
        <Icon className="text-muted-foreground size-4" strokeWidth={1.5} />
        <span>{label}</span>
      </CommandItem>
    );
  }

  return (
    <CommandDialog
      open={open}
      onOpenChange={setOpen}
      title={t("title")}
      description={t("description")}
    >
      <Command>
        <CommandInput placeholder={t("placeholder")} />
        <CommandList>
          <CommandEmpty>{t("noMatches")}</CommandEmpty>
          <CommandGroup heading={tGroups("knowledge")}>{knowledge.map(renderItem)}</CommandGroup>
          <CommandSeparator />
          <CommandGroup heading={tGroups("operations")}>{operations.map(renderItem)}</CommandGroup>
          <CommandSeparator />
          <CommandGroup heading={tGroups("administration")}>
            {administration.map(renderItem)}
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading={t("reference")}>{reference.map(renderItem)}</CommandGroup>
        </CommandList>
      </Command>
    </CommandDialog>
  );
}

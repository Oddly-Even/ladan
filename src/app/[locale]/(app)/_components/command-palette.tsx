"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Sparkles } from "lucide-react";

import { useAbility } from "@casl/react";

import { useRouter } from "@/i18n/navigation";
import type { AppAbility } from "@/lib/auth/rbac";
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
import { useGoalFunnel } from "./goal-funnel/goal-funnel-context";
import {
  ADMIN,
  COMPLIANCE,
  DATA_SOURCES,
  INTEGRATIONS,
  KNOWLEDGE,
  OPERATIONS,
  REFERENCE,
  SERVING,
  TOP_LEVEL,
  navFlagOn,
  type NavEntry,
  type NavFeatureFlags,
} from "./nav";

/**
 * Palette sections mirror the sidebar groups, in the same pipeline order
 * (shared `nav.ts` data). The Integrations submenu is flattened into its
 * parent group's section; the top-level dashboard rides with Knowledge.
 */
const SECTIONS: { groupKey: string; entries: NavEntry[] }[] = [
  { groupKey: "dataSources", entries: DATA_SOURCES },
  { groupKey: "knowledge", entries: [...TOP_LEVEL, ...KNOWLEDGE] },
  { groupKey: "serving", entries: SERVING },
  { groupKey: "operations", entries: OPERATIONS },
  { groupKey: "compliance", entries: COMPLIANCE },
  { groupKey: "administration", entries: [...ADMIN, ...INTEGRATIONS] },
  { groupKey: "reference", entries: REFERENCE },
];

/**
 * ⌘K palette. Uses shadcn `Command` (cmdk) for keyboard nav + fuzzy filter.
 * Global shortcut ⌘K / Ctrl+K toggles open. Entries and grouping come from
 * the same nav config as the sidebar, filtered by the same capabilities.
 */
export function CommandPalette({ featureFlags }: { featureFlags: NavFeatureFlags }) {
  const router = useRouter();
  const tSidebar = useTranslations("Sidebar");
  const t = useTranslations("CommandPalette");
  const tFunnel = useTranslations("GoalFunnel");
  const ability = useAbility<AppAbility>();
  const funnel = useGoalFunnel();
  const [open, setOpen] = useState(false);

  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      // Let an active editor claim ⌘K (e.g. the curated editor's link picker).
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || el.tagName === "INPUT" || el.tagName === "TEXTAREA")) {
        return;
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((prev) => !prev);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  function go(entry: NavEntry) {
    setOpen(false);
    if (entry.external) {
      window.location.assign(entry.href);
    } else {
      router.push(entry.href);
    }
  }

  const visible = (entry: NavEntry) =>
    (!entry.can || ability.can(entry.can[0], entry.can[1])) && navFlagOn(entry, featureFlags);
  const sections = SECTIONS.map((section) => ({
    ...section,
    entries: section.entries.filter(visible),
  })).filter((section) => section.entries.length > 0);

  function renderItem(entry: NavEntry) {
    const label = tSidebar(entry.labelKey);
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
          {funnel.canUse ? (
            <CommandGroup heading={t("actionsHeading")}>
              <CommandItem
                value={tFunnel("paletteCommand")}
                onSelect={() => {
                  setOpen(false);
                  funnel.open();
                }}
              >
                <Sparkles className="text-muted-foreground size-4" strokeWidth={1.5} />
                <span>{tFunnel("paletteCommand")}</span>
              </CommandItem>
            </CommandGroup>
          ) : null}
          {sections.map((section, index) => (
            <div key={section.groupKey}>
              {index > 0 || funnel.canUse ? <CommandSeparator /> : null}
              <CommandGroup heading={tSidebar(`groups.${section.groupKey}`)}>
                {section.entries.map(renderItem)}
              </CommandGroup>
            </div>
          ))}
        </CommandList>
      </Command>
    </CommandDialog>
  );
}

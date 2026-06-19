"use client";

import { Settings2, Wand2, Palette, type LucideIcon } from "lucide-react";
import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import type { SettingsSection } from "./sections";

const ITEMS: { section: SettingsSection; icon: LucideIcon; labelKey: string }[] = [
  { section: "allmant", icon: Settings2, labelKey: "nav.allmant" },
  { section: "bygg", icon: Wand2, labelKey: "nav.bygg" },
  { section: "marke", icon: Palette, labelKey: "nav.marke" },
];

/** The left "SEKTIONER" sub-nav. URL-driven (`?s=`) so a save's refresh keeps the section. */
export function SettingsNav({ active }: { active: SettingsSection }) {
  const t = useTranslations("Settings");
  return (
    <nav aria-label={t("sectionsLabel")} className="flex flex-col gap-1">
      <span className="text-muted-foreground mb-2 px-3 font-mono text-[10.5px] font-medium tracking-[0.08em] uppercase">
        {t("sectionsLabel")}
      </span>
      {ITEMS.map(({ section, icon: Icon, labelKey }) => {
        const isActive = section === active;
        return (
          <Link
            key={section}
            href={{ pathname: "/settings", query: { s: section } }}
            aria-current={isActive ? "page" : undefined}
            className={cn(
              "flex h-9 items-center gap-2.5 rounded-lg px-3 text-sm font-medium transition-colors",
              isActive ? "bg-brand-muted text-brand-strong" : "text-foreground hover:bg-muted",
            )}
          >
            <Icon
              className={cn(
                "size-4 shrink-0",
                isActive ? "text-brand-strong" : "text-muted-foreground",
              )}
              strokeWidth={1.75}
            />
            {t(labelKey)}
          </Link>
        );
      })}
    </nav>
  );
}

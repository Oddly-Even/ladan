"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The shared save control for every settings section: a floating action bar that
 * surfaces only while a section has unsaved edits (Linear/Figma style). It sticks
 * just above the bottom of the viewport, centered in the content column, so it
 * stays in reach while a long section scrolls and reads as a deliberate control
 * rather than a strip clipped to the column edge. Each section owns its own dirty
 * tracking and passes it in; the labels override so the Bygg-guiden section can
 * read "Återställ till standard" / "Spara ändringar".
 */
export function SectionFooter({
  dirty,
  saving,
  onSave,
  onReset,
  saveLabel,
  resetLabel,
  className,
}: {
  dirty: boolean;
  saving: boolean;
  onSave: () => void;
  onReset: () => void;
  saveLabel?: string;
  resetLabel?: string;
  className?: string;
}) {
  const t = useTranslations("Settings.footer");

  // Nothing to act on when the section is pristine — keep the surface clean.
  if (!dirty && !saving) return null;

  return (
    // Full-width sticky rail is click-through; only the floating pill captures
    // pointer events, so it never blocks the content scrolling behind it.
    <div className={cn("pointer-events-none sticky bottom-6 z-20 flex justify-center", className)}>
      <div className="bg-card/95 pointer-events-auto flex items-center gap-3 rounded-full border py-2 pr-5 pl-5 shadow-lg backdrop-blur">
        <p className="text-muted-foreground text-[13px]">{t("dirty")}</p>
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onReset} disabled={saving}>
            {resetLabel ?? t("reset")}
          </Button>
          <Button type="button" size="sm" onClick={onSave} disabled={saving}>
            {saving ? t("saving") : (saveLabel ?? t("save"))}
          </Button>
        </div>
      </div>
    </div>
  );
}

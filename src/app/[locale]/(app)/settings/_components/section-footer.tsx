"use client";

import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * The sticky save bar shared by every settings section: a left-aligned dirty-
 * state status, a ghost reset, and a primary save. Sticks to the bottom of the
 * content column so it stays in reach while a long section scrolls. Each section
 * owns its own dirty tracking and passes it in; the labels override so the
 * Bygg-guiden section can read "Återställ till standard" / "Spara ändringar".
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
  return (
    <div
      className={cn(
        "bg-background/85 sticky bottom-0 z-10 mt-2 flex items-center justify-between gap-4 border-t py-4 backdrop-blur",
        className,
      )}
    >
      <p className="text-muted-foreground text-[13px]">{dirty ? t("dirty") : t("clean")}</p>
      <div className="flex items-center gap-2">
        <Button type="button" variant="ghost" onClick={onReset} disabled={!dirty || saving}>
          {resetLabel ?? t("reset")}
        </Button>
        <Button type="button" onClick={onSave} disabled={!dirty || saving}>
          {saving ? t("saving") : (saveLabel ?? t("save"))}
        </Button>
      </div>
    </div>
  );
}

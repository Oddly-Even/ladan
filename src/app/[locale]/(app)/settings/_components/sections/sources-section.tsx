"use client";

/**
 * Källor section — per-source-type availability switches. Each flip saves
 * immediately through its own audited command (like the query-tracking
 * switch): the setting is a policy toggle, not part of a save-the-whole-form
 * flow. Disabling hides the type from every source picker and rejects its
 * create commands; existing sources keep running.
 */
import { useState } from "react";
import { Database } from "lucide-react";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { useRouter } from "@/i18n/navigation";
import { Card, CardSectionHeader } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { setSourceTypeEnabledAction } from "@/app/actions/instance-settings";
import {
  TOGGLEABLE_SOURCE_TYPES,
  type SourceTypeSettings,
  type ToggleableSourceType,
} from "@/lib/instance-settings/types";

/** i18n-safe key form ("open-data" → "openData"). */
const TYPE_KEY: Record<ToggleableSourceType, "web" | "push" | "curated" | "openData"> = {
  web: "web",
  push: "push",
  curated: "curated",
  "open-data": "openData",
};

export function SourcesSection({ settings }: { settings: SourceTypeSettings }) {
  const t = useTranslations("Settings.sources");
  const router = useRouter();
  const [enabled, setEnabled] = useState(settings);
  const [busy, setBusy] = useState<ToggleableSourceType | null>(null);

  async function onToggle(sourceType: ToggleableSourceType, next: boolean) {
    setBusy(sourceType);
    setEnabled((prev) => ({ ...prev, [sourceType]: next }));
    try {
      await setSourceTypeEnabledAction({ sourceType, enabled: next });
      toast.success(t(next ? "toastEnabled" : "toastDisabled"));
      router.refresh();
    } catch (err) {
      setEnabled((prev) => ({ ...prev, [sourceType]: !next }));
      toast.error(err instanceof Error ? err.message : t("errorFallback"));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid gap-6">
      <Card className="gap-0 overflow-hidden p-0">
        <CardSectionHeader icon={Database} label={t("title")} />
        <p className="text-muted-foreground px-5 pt-4 text-[12.5px] leading-relaxed">{t("lede")}</p>
        <div className="divide-border-subtle grid divide-y">
          {TOGGLEABLE_SOURCE_TYPES.map((sourceType) => {
            const key = TYPE_KEY[sourceType];
            return (
              <div key={sourceType} className="flex items-center justify-between gap-6 p-5">
                <div className="grid gap-1">
                  <Label htmlFor={`source-type-${sourceType}`} className="text-sm font-semibold">
                    {t(`types.${key}.label`)}
                  </Label>
                  <p className="text-muted-foreground text-[12px] leading-relaxed">
                    {t(`types.${key}.description`)}
                  </p>
                </div>
                <Switch
                  id={`source-type-${sourceType}`}
                  checked={enabled[sourceType]}
                  disabled={busy !== null}
                  onCheckedChange={(next) => onToggle(sourceType, next === true)}
                />
              </div>
            );
          })}
        </div>
      </Card>
    </div>
  );
}

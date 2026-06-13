"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import { Switch } from "@/components/ui/switch";
import { setFeatureSettingAction } from "@/app/actions/feature-settings";
import type { FeatureKey } from "@/lib/usage/features";

/**
 * On/off switch for one optional feature. Optimistic; reverts on failure.
 * Turning a feature off stops it from making any LLM calls.
 */
export function FeatureToggle({ feature, enabled }: { feature: FeatureKey; enabled: boolean }) {
  const t = useTranslations("Costs");
  const router = useRouter();
  const [on, setOn] = useState(enabled);
  const [pending, setPending] = useState(false);

  async function toggle(next: boolean): Promise<void> {
    setPending(true);
    setOn(next);
    try {
      await setFeatureSettingAction({ feature, enabled: next });
      toast.success(next ? t("feature.toggledOn") : t("feature.toggledOff"));
      router.refresh();
    } catch (err) {
      setOn(!next);
      toast.error(err instanceof Error ? err.message : t("feature.toggleFailed"));
    } finally {
      setPending(false);
    }
  }

  return (
    <Switch
      checked={on}
      disabled={pending}
      onCheckedChange={(c) => toggle(c === true)}
      aria-label={t("feature.toggleAria", { feature: t(`feature.${feature}`) })}
    />
  );
}

"use client";

/**
 * The Beteende section's three switches — the operator vocabulary (Kunskap /
 * Dataset / Verktyg) over the stored capability list, via the shared group
 * mapping. Toggling writes the whole group through the update command, which
 * re-syncs every live channel grant, so the policy really does apply
 * everywhere at once. The last enabled group can't be switched off (the
 * schema requires at least one capability) — the reason is shown inline, not
 * as a tooltip.
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Switch } from "@/components/ui/switch";
import { updateServiceAction } from "@/app/actions/services";
import {
  SERVICE_CAPABILITY_GROUP_ORDER,
  enabledGroups,
  toggleGroup,
  type ServiceCapabilityGroup,
} from "@/lib/services/capability-groups";
import type { Capability } from "@/lib/mcp/tools/capabilities";

export function ServiceBehaviorSwitches({
  slug,
  capabilities,
  disabled = false,
}: {
  slug: string;
  capabilities: Capability[];
  /** Read-only rendering for operators without update rights. */
  disabled?: boolean;
}) {
  const t = useTranslations("Services.detail.behavior");
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  const on = new Set(enabledGroups(capabilities));

  async function onToggle(group: ServiceCapabilityGroup, next: boolean) {
    setBusy(true);
    try {
      await updateServiceAction(slug, { capabilities: toggleGroup(capabilities, group, next) });
      toast.success(t("toastUpdated"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="divide-border-subtle grid divide-y">
      {SERVICE_CAPABILITY_GROUP_ORDER.map((group) => {
        const checked = on.has(group);
        const lastOn = checked && on.size === 1;
        return (
          <div key={group} className="flex items-start justify-between gap-6 px-5 py-4">
            <div className="grid gap-0.5">
              <label
                htmlFor={`service-behavior-${group}`}
                className="text-[13.5px] font-semibold tracking-[-0.005em]"
              >
                {t(`group.${group}`)}
              </label>
              <p
                id={`service-behavior-${group}-description`}
                className="text-muted-foreground text-[12.5px] leading-relaxed"
              >
                {t(`groupDescription.${group}`)}
                {lastOn && !disabled ? (
                  <span className="text-foreground/70 block">{t("lastGroupLocked")}</span>
                ) : null}
              </p>
            </div>
            <Switch
              id={`service-behavior-${group}`}
              aria-describedby={`service-behavior-${group}-description`}
              checked={checked}
              disabled={disabled || busy || lastOn}
              onCheckedChange={(next) => onToggle(group, next === true)}
            />
          </div>
        );
      })}
    </div>
  );
}

"use client";

/**
 * The Beteende section's switches — the operator vocabulary (one switch per
 * behavior group) over the stored capability list, via the shared group
 * mapping. Toggling writes the whole group through the update command, which
 * re-syncs every live channel grant, so the policy really does apply
 * everywhere at once. Two locks, each with its reason shown inline rather
 * than as a tooltip: the last enabled group can't be switched off (the schema
 * requires at least one capability), and session-intake groups can't be
 * switched on while a public channel is live (the grant behind an anonymous
 * endpoint would inherit them).
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Switch } from "@/components/ui/switch";
import { updateServiceAction } from "@/app/actions/services";
import {
  SERVICE_CAPABILITY_GROUP_ORDER,
  SERVICE_CAPABILITY_GROUPS,
  enabledGroups,
  publicChannelBlockers,
  toggleGroup,
  type ServiceCapabilityGroup,
} from "@/lib/services/capability-groups";
import type { Capability } from "@/lib/mcp/tools/capabilities";

export function ServiceBehaviorSwitches({
  slug,
  capabilities,
  publicChannelLive,
  disabled = false,
}: {
  slug: string;
  capabilities: Capability[];
  /** A live anonymous channel exists — session-intake groups stay off. */
  publicChannelLive: boolean;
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
        const publicLocked =
          !checked &&
          publicChannelLive &&
          publicChannelBlockers(SERVICE_CAPABILITY_GROUPS[group]).length > 0;
        return (
          <div key={group} className="flex items-start justify-between gap-6 px-5 py-4">
            <div className="grid gap-0.5">
              <label
                htmlFor={`service-behavior-${group}`}
                className="text-[14px] font-semibold tracking-[-0.005em]"
              >
                {t(`group.${group}`)}
              </label>
              <p
                id={`service-behavior-${group}-description`}
                className="text-muted-foreground text-[12px] leading-relaxed"
              >
                {t(`groupDescription.${group}`)}
                {lastOn && !disabled ? (
                  <span className="text-foreground/70 block">{t("lastGroupLocked")}</span>
                ) : null}
                {publicLocked && !disabled ? (
                  <span className="text-foreground/70 block">{t("publicChannelLocked")}</span>
                ) : null}
              </p>
            </div>
            <Switch
              id={`service-behavior-${group}`}
              aria-describedby={`service-behavior-${group}-description`}
              checked={checked}
              disabled={disabled || busy || lastOn || publicLocked}
              onCheckedChange={(next) => onToggle(group, next === true)}
            />
          </div>
        );
      })}
    </div>
  );
}

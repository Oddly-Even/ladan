"use client";

/**
 * Bridges the gap between connected content and capabilities: dataset sources
 * and tabular uploads (CSV/XLSX) are only queryable when the Dataset group is
 * on, but nothing else in the builder says so — an operator who uploads ten
 * CSVs reasonably assumes "Kunskap" covers them. Renders only when tabular
 * content exists AND the group is off; enabling goes through the same update
 * path as the behaviour switches (channel grants re-sync automatically).
 */
import { useState } from "react";
import { CircleAlert } from "lucide-react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { updateServiceAction } from "@/app/actions/services";
import { enabledGroups, toggleGroup } from "@/lib/services/capability-groups";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import { cn } from "@/lib/utils";

export function DatasetCapabilityHint({
  slug,
  capabilities,
  count,
  variant = "callout",
  disabled = false,
}: {
  slug: string;
  capabilities: Capability[];
  /** Dataset sources + tabular uploads across the declared spaces. */
  count: number;
  /** `callout` on the Behaviour surfaces, `warning` on the review step. */
  variant?: "callout" | "warning";
  /** Read-only rendering for operators without update rights. */
  disabled?: boolean;
}) {
  const t = useTranslations("Services.detail.behavior.datasetHint");
  const tBehavior = useTranslations("Services.detail.behavior");
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  if (count === 0 || enabledGroups(capabilities).includes("queryDatasets")) return null;

  async function enable() {
    setBusy(true);
    try {
      await updateServiceAction(slug, {
        capabilities: toggleGroup(capabilities, "queryDatasets", true),
      });
      toast.success(tBehavior("toastUpdated"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : tBehavior("toastErrorFallback"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className={cn(
        "flex flex-wrap items-start gap-x-3 gap-y-2 text-[12px] leading-relaxed",
        variant === "callout"
          ? "border-warning/40 bg-warning/5 rounded-lg border px-4 py-3"
          : "text-warning",
      )}
    >
      {/* The live region wraps only the message. A `role="status"` container
          holding the button would announce an interactive control on every
          re-announce, which assistive tech is not meant to navigate into. */}
      <p
        role="status"
        className={cn("flex min-w-0 flex-1 items-start gap-1.5", variant === "callout" && "m-0")}
      >
        <CircleAlert
          className={cn("mt-0.5 size-3.5 shrink-0", variant === "callout" && "text-warning")}
          aria-hidden
        />
        <span className={variant === "callout" ? "text-foreground" : undefined}>
          {t("text", { count })}
        </span>
      </p>
      {!disabled ? (
        <Button size="sm" variant="outline" onClick={enable} disabled={busy}>
          {t("cta")}
        </Button>
      ) : null}
    </div>
  );
}

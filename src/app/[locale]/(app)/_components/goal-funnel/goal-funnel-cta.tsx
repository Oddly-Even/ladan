"use client";

/**
 * Dashboard call-to-action for the goal funnel. `hero` is the empty/idle
 * deployment's primary prompt; `compact` is the always-present button shown on
 * an active deployment (the funnel must never be hidden once there's content).
 * Both open the one layout-mounted wizard. Renders nothing when the funnel is
 * unavailable (no helper model / no create rights).
 */
import { useTranslations } from "next-intl";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { useGoalFunnel } from "./goal-funnel-context";

export function GoalFunnelCta({ variant = "compact" }: { variant?: "hero" | "compact" }) {
  const t = useTranslations("Dashboard.outcome");
  const funnel = useGoalFunnel();
  if (!funnel.canUse) return null;

  if (variant === "hero") {
    return (
      <EmptyState
        icon={<Sparkles className="size-5" />}
        title={t("title")}
        description={t("body")}
        primaryAction={
          <Button type="button" onClick={() => funnel.open()}>
            <Sparkles className="size-4" />
            {t("cta")}
          </Button>
        }
      />
    );
  }

  return (
    <Button type="button" variant="outline" onClick={() => funnel.open()}>
      <Sparkles className="size-4" />
      {t("cta")}
    </Button>
  );
}

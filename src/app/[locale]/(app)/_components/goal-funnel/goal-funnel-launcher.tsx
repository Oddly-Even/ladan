"use client";

/**
 * Topbar launcher for the goal funnel — a persistent "✨ New from a goal" action
 * so the outcome-first flow is visible without keyboard discovery. Renders
 * nothing when the funnel is unavailable (no helper model / no create rights).
 */
import { useTranslations } from "next-intl";
import { Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useGoalFunnel } from "./goal-funnel-context";

export function GoalFunnelLauncher() {
  const t = useTranslations("GoalFunnel");
  const funnel = useGoalFunnel();
  if (!funnel.canUse) return null;
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("launcher")}
            onClick={funnel.open}
          >
            <Sparkles className="size-4" />
          </Button>
        }
      />
      <TooltipContent>{t("launcher")}</TooltipContent>
    </Tooltip>
  );
}

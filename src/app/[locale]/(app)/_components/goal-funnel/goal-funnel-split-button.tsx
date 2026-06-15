"use client";

/**
 * Wraps a page's primary "create" button with an attached caret that opens the
 * goal funnel — so "Bygg från ändamål" is one click away on the create surfaces
 * without disturbing the plain create action. Renders the children alone (no
 * caret) when the funnel is unavailable, so callers can wrap unconditionally.
 */
import { useTranslations } from "next-intl";
import { ChevronDown, Sparkles } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useGoalFunnel } from "./goal-funnel-context";

export function GoalFunnelSplitButton({ children }: { children: React.ReactNode }) {
  const t = useTranslations("GoalFunnel");
  const funnel = useGoalFunnel();
  if (!funnel.canUse) return <>{children}</>;

  return (
    <ButtonGroup>
      {children}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={<Button type="button" size="icon" aria-label={t("splitMenuAria")} />}
        >
          <ChevronDown className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onClick={() => funnel.open()}>
            <Sparkles className="size-4" />
            <div className="grid gap-0.5">
              <span>{t("menuItem")}</span>
              <span className="text-muted-foreground text-xs">{t("menuItemDescription")}</span>
            </div>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </ButtonGroup>
  );
}

"use client";

/**
 * ONE create path for services: a split button where the guided build is the
 * primary action and the blank declaration is the secondary menu choice — the
 * hierarchy the design review asked for (two competing buttons read as two
 * products). Falls back to the plain "Ny tjänst" button when the funnel is
 * unavailable (no helper model / missing rights).
 */
import { useState } from "react";
import { SquarePen, Sparkles } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import { useGoalFunnel } from "../../_components/goal-funnel/goal-funnel-context";
import { GoalFunnelSplitButton } from "../../_components/goal-funnel/goal-funnel-split-button";
import { NewServiceDialog } from "./new-service-dialog";

export function ServiceCreateActions() {
  const t = useTranslations("Services");
  const funnel = useGoalFunnel();
  const [blankOpen, setBlankOpen] = useState(false);

  return (
    <>
      {funnel.canUse ? (
        <GoalFunnelSplitButton
          menuLabel={t("createMenu.label")}
          funnelFirst
          funnelItem={{
            label: t("createMenu.guidedTitle"),
            description: t("createMenu.guidedDescription"),
            badge: t("createMenu.recommended"),
          }}
          blankItem={{
            icon: <SquarePen />,
            label: t("createMenu.blankTitle"),
            description: t("createMenu.blankDescription"),
            onSelect: () => setBlankOpen(true),
          }}
        >
          <Button type="button" onClick={() => funnel.open()}>
            <Sparkles className="size-4" aria-hidden />
            {t("buildService")}
          </Button>
        </GoalFunnelSplitButton>
      ) : (
        <Button type="button" onClick={() => setBlankOpen(true)}>
          {t("newDialog.openButton")}
        </Button>
      )}
      <NewServiceDialog open={blankOpen} onOpenChange={setBlankOpen} renderTrigger={false} />
    </>
  );
}

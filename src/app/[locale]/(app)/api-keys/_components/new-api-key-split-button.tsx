"use client";

/**
 * The "Ny åtkomst" split button. The main button opens the blank wizard; the
 * caret docks a menu under the group with a "Tom åtkomst" path (same blank
 * wizard) and "Bygg från ändamål" (the goal funnel). Both the main button and
 * the menu's blank item drive one shared, controlled dialog — see the
 * "Split-knapp (Ny åtkomst, utfälld)" design handoff.
 */
import { useState } from "react";
import { useTranslations } from "next-intl";
import { FilePlus2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { GoalFunnelSplitButton } from "../../_components/goal-funnel/goal-funnel-split-button";
import { NewApiKeyDialog } from "../new-api-key-dialog";
import type { CollectionOption } from "./scope-fields";

export function NewApiKeySplitButton({
  collections,
  initialOpen = false,
  compact = false,
}: {
  collections: CollectionOption[];
  initialOpen?: boolean;
  /** h-7 button for the master panel's tight header row. */
  compact?: boolean;
}) {
  const t = useTranslations("ApiKeys");
  const [open, setOpen] = useState(initialOpen);

  return (
    <>
      <GoalFunnelSplitButton
        size={compact ? "sm" : undefined}
        menuLabel={t("createMenu.label")}
        blankItem={{
          icon: <FilePlus2 />,
          label: t("createMenu.blankTitle"),
          description: t("createMenu.blankDescription"),
          onSelect: () => setOpen(true),
        }}
      >
        <Button type="button" size={compact ? "sm" : "default"} onClick={() => setOpen(true)}>
          {t(compact ? "panel.newButton" : "page.newButton")}
        </Button>
      </GoalFunnelSplitButton>
      <NewApiKeyDialog
        collections={collections}
        open={open}
        onOpenChange={setOpen}
        renderTrigger={false}
      />
    </>
  );
}

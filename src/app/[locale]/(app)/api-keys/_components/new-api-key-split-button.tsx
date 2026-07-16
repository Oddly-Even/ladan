"use client";

/** Advanced grant creation from the technical access registry. */
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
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
      <Button type="button" size={compact ? "sm" : "default"} onClick={() => setOpen(true)}>
        {t(compact ? "panel.newButton" : "page.newButton")}
      </Button>
      <NewApiKeyDialog
        collections={collections}
        open={open}
        onOpenChange={setOpen}
        renderTrigger={false}
      />
    </>
  );
}

"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import type { EmbeddingModelOption } from "@/components/inline-collection-create";
import { type AvailableCollection } from "@/app/[locale]/(app)/collections/[slug]/new-source-dialog";
import { CuratedSourceDialog } from "@/app/[locale]/(app)/collections/[slug]/curated-source-dialog";

/**
 * Header action for the curated catalog: opens the curated-source create dialog
 * in collection-picker mode (no fixed collection slug), then routes to the new
 * source's editor on success. Reuses the collection-scoped dialog so the create
 * shape and validation never drift.
 */
export function NewCuratedSourceButton({
  availableCollections,
  embeddingModels,
  defaultEmbeddingModelId,
}: {
  availableCollections?: AvailableCollection[];
  embeddingModels?: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
}) {
  const t = useTranslations("Sources.curated");
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Plus data-icon="inline-start" />
        {t("newSource")}
      </Button>
      <CuratedSourceDialog
        open={open}
        onOpenChange={setOpen}
        availableCollections={availableCollections}
        embeddingModels={embeddingModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
      />
    </>
  );
}

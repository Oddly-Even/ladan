"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import type { EmbeddingModelOption } from "@/components/inline-collection-create";
import { type AvailableCollection } from "../../collections/[slug]/new-source-dialog";
import { PushSourceDialog } from "../../collections/[slug]/push-source-dialog";

export function CreatePushSourceButton({
  availableCollections,
  embeddingModels,
  defaultEmbeddingModelId,
}: {
  availableCollections?: AvailableCollection[];
  embeddingModels?: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
}) {
  const t = useTranslations("Sources.create");
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button onClick={() => setOpen(true)}>{t("openButton")}</Button>
      <PushSourceDialog
        availableCollections={availableCollections}
        embeddingModels={embeddingModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
        open={open}
        onOpenChange={setOpen}
      />
    </>
  );
}

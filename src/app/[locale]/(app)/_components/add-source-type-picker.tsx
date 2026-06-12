"use client";

import { useState } from "react";
import { Globe, Table2, Webhook } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import type { EmbeddingModelOption } from "@/components/inline-collection-create";
import { NewSourceDialog, type AvailableCollection } from "../collections/[slug]/new-source-dialog";
import { PushSourceDialog } from "../collections/[slug]/push-source-dialog";
import { DatasetSourceDialog } from "../collections/[slug]/dataset-source-dialog";

export function AddSourceTypePicker({
  collectionSlug,
  embeddingModelName,
  availableCollections,
  embeddingModels,
  defaultEmbeddingModelId,
}: {
  collectionSlug?: string;
  embeddingModelName?: string;
  availableCollections?: AvailableCollection[];
  embeddingModels?: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
}) {
  const t = useTranslations("Sources.create");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [webOpen, setWebOpen] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);
  const [datasetOpen, setDatasetOpen] = useState(false);

  function chooseWeb() {
    setPickerOpen(false);
    setWebOpen(true);
  }

  function choosePush() {
    setPickerOpen(false);
    setPushOpen(true);
  }

  function chooseDataset() {
    setPickerOpen(false);
    setDatasetOpen(true);
  }

  return (
    <>
      <Button onClick={() => setPickerOpen(true)}>{t("openButton")}</Button>
      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>{t("description")}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Button
              type="button"
              variant="outline"
              className="h-auto justify-start gap-3 px-3 py-3 text-left"
              onClick={chooseWeb}
            >
              <Globe className="size-4 shrink-0" strokeWidth={1.75} />
              <span className="grid gap-0.5">
                <span className="text-sm font-medium">{t("webTitle")}</span>
                <span className="text-muted-foreground text-xs font-normal">
                  {t("webDescription")}
                </span>
              </span>
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-auto justify-start gap-3 px-3 py-3 text-left"
              onClick={choosePush}
            >
              <Webhook className="size-4 shrink-0" strokeWidth={1.75} />
              <span className="grid gap-0.5">
                <span className="text-sm font-medium">{t("pushTitle")}</span>
                <span className="text-muted-foreground text-xs font-normal">
                  {t("pushDescription")}
                </span>
              </span>
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-auto justify-start gap-3 px-3 py-3 text-left"
              onClick={chooseDataset}
            >
              <Table2 className="size-4 shrink-0" strokeWidth={1.75} />
              <span className="grid gap-0.5">
                <span className="text-sm font-medium">{t("datasetTitle")}</span>
                <span className="text-muted-foreground text-xs font-normal">
                  {t("datasetDescription")}
                </span>
              </span>
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      <NewSourceDialog
        collectionSlug={collectionSlug}
        embeddingModelName={embeddingModelName}
        availableCollections={availableCollections}
        embeddingModels={embeddingModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
        open={webOpen}
        onOpenChange={setWebOpen}
        hideTrigger
      />
      <PushSourceDialog
        collectionSlug={collectionSlug}
        availableCollections={availableCollections}
        embeddingModels={embeddingModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
        open={pushOpen}
        onOpenChange={setPushOpen}
      />
      <DatasetSourceDialog
        collectionSlug={collectionSlug}
        availableCollections={availableCollections}
        embeddingModels={embeddingModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
        open={datasetOpen}
        onOpenChange={setDatasetOpen}
      />
    </>
  );
}

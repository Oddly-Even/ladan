"use client";

import { useState } from "react";
import { Globe, Landmark, NotebookPen, Webhook } from "lucide-react";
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
import { Link } from "@/i18n/navigation";
import { NewSourceDialog, type AvailableCollection } from "../collections/[slug]/new-source-dialog";
import { PushSourceDialog } from "../collections/[slug]/push-source-dialog";
import { CuratedSourceDialog } from "../collections/[slug]/curated-source-dialog";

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
  const [curatedOpen, setCuratedOpen] = useState(false);

  function chooseWeb() {
    setPickerOpen(false);
    setWebOpen(true);
  }

  function choosePush() {
    setPickerOpen(false);
    setPushOpen(true);
  }

  function chooseCurated() {
    setPickerOpen(false);
    setCuratedOpen(true);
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
              onClick={chooseCurated}
            >
              <NotebookPen className="size-4 shrink-0" strokeWidth={1.75} />
              <span className="grid gap-0.5">
                <span className="text-sm font-medium">{t("curatedTitle")}</span>
                <span className="text-muted-foreground text-xs font-normal">
                  {t("curatedDescription")}
                </span>
              </span>
            </Button>
            {/* Open-data sources (catalog entries, e-services, datasets)
                are installed from the dedicated /open-data surface. */}
            <Link
              href="/open-data"
              onClick={() => setPickerOpen(false)}
              className="border-border hover:bg-muted/50 flex items-center gap-3 rounded-md border border-dashed px-3 py-3 text-left transition-colors"
            >
              <Landmark className="size-4 shrink-0" strokeWidth={1.75} />
              <span className="grid gap-0.5">
                <span className="text-sm font-medium">{t("openDataTitle")}</span>
                <span className="text-muted-foreground text-xs font-normal">
                  {t("openDataDescription")}
                </span>
              </span>
            </Link>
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
      <CuratedSourceDialog
        collectionSlug={collectionSlug}
        availableCollections={availableCollections}
        embeddingModels={embeddingModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
        open={curatedOpen}
        onOpenChange={setCuratedOpen}
      />
    </>
  );
}

"use client";

import { useState } from "react";
import { Globe, Webhook } from "lucide-react";
import { useTranslations } from "next-intl";

import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { NewSourceDialog, type AvailableCollection } from "../collections/[slug]/new-source-dialog";
import { PushSourceDialog } from "../collections/[slug]/push-source-dialog";

export function AddSourceTypePicker({
  collectionSlug,
  embeddingModelName,
  availableCollections,
  webHref,
}: {
  collectionSlug?: string;
  embeddingModelName?: string;
  availableCollections?: AvailableCollection[];
  webHref?: string;
}) {
  const t = useTranslations("Sources.create");
  const [pickerOpen, setPickerOpen] = useState(false);
  const [webOpen, setWebOpen] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);

  function chooseWeb() {
    setPickerOpen(false);
    setWebOpen(true);
  }

  function choosePush() {
    setPickerOpen(false);
    setPushOpen(true);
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
            {webHref ? (
              <Button
                variant="outline"
                className="h-auto justify-start gap-3 px-3 py-3 text-left"
                nativeButton={false}
                render={<Link href={webHref} />}
              >
                <Globe className="size-4 shrink-0" strokeWidth={1.75} />
                <span className="grid gap-0.5">
                  <span className="text-sm font-medium">{t("webTitle")}</span>
                  <span className="text-muted-foreground text-xs font-normal">
                    {t("webDescription")}
                  </span>
                </span>
              </Button>
            ) : (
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
            )}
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
          </div>
        </DialogContent>
      </Dialog>

      {webHref ? null : (
        <NewSourceDialog
          collectionSlug={collectionSlug}
          embeddingModelName={embeddingModelName}
          availableCollections={availableCollections}
          open={webOpen}
          onOpenChange={setWebOpen}
          hideTrigger
        />
      )}
      <PushSourceDialog
        collectionSlug={collectionSlug}
        availableCollections={availableCollections}
        open={pushOpen}
        onOpenChange={setPushOpen}
      />
    </>
  );
}

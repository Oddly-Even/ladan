"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { createPushSourceAction } from "@/app/actions/sources";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { FormDialog } from "@/components/ui/form-dialog";
import { InputGroup, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { AvailableCollection } from "./new-source-dialog";

export function PushSourceDialog({
  open,
  onOpenChange,
  collectionSlug,
  availableCollections,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  collectionSlug?: string;
  availableCollections?: AvailableCollection[];
}) {
  const t = useTranslations("Collections.sources.new");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [pickedCollectionSlug, setPickedCollectionSlug] = useState(collectionSlug ?? "");
  const [pushName, setPushName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const effectiveSlug = collectionSlug ?? pickedCollectionSlug;

  function close() {
    onOpenChange(false);
    setTimeout(() => {
      if (!collectionSlug) setPickedCollectionSlug("");
      setPushName("");
      setSubmitting(false);
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!effectiveSlug) {
      toast.error(t("pushCollectionRequired"));
      return;
    }
    setSubmitting(true);
    try {
      const source = await createPushSourceAction(effectiveSlug, {
        kind: "push",
        name: pushName,
      });
      toast.success(t("pushToastSuccess"));
      // The source's detail page is where the ingest endpoint + copy button
      // live, so land the operator there instead of re-rendering the form.
      close();
      router.push(`/sources/push/${source.id}`);
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setSubmitting(false);
    }
  }

  // A push source must live in a collection. When the operator has none yet
  // (and we're not already scoped to one), send them to the collections flow
  // to create one first instead of dead-ending on an empty picker.
  if (!collectionSlug && (availableCollections?.length ?? 0) === 0) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t("pushTitle")}</DialogTitle>
            <DialogDescription>{t("pushNoCollection")}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {tCommon("cancel")}
            </Button>
            <Button
              type="button"
              onClick={() => {
                onOpenChange(false);
                router.push("/collections");
              }}
            >
              {t("pushGoToCollections")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(next) : close())}
      contentClassName="sm:max-w-lg"
      title={t("pushTitle")}
      description={t("pushDescription")}
      onSubmit={onSubmit}
      submitLabel={submitting ? t("submitting") : t("pushSubmit")}
      submitting={submitting}
      submitDisabled={!effectiveSlug || !pushName.trim()}
    >
      {!collectionSlug ? (
        <div className="grid gap-2">
          <Label htmlFor="pushCollection">{t("collectionLabel")}</Label>
          <Select
            value={pickedCollectionSlug}
            onValueChange={(v) => v && setPickedCollectionSlug(v)}
            required
          >
            <SelectTrigger id="pushCollection" className="w-full">
              <SelectValue placeholder={t("collectionPlaceholder")}>
                {(value: unknown) => {
                  const match = availableCollections?.find((c) => c.slug === value);
                  return match ? match.name : t("collectionPlaceholder");
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {availableCollections?.map((c) => (
                <SelectItem key={c.slug} value={c.slug}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      ) : null}

      <div className="grid gap-2">
        <Label htmlFor="pushName">{t("pushNameLabel")}</Label>
        <InputGroup>
          <InputGroupInput
            id="pushName"
            required
            value={pushName}
            onChange={(e) => setPushName(e.target.value)}
            placeholder={t("pushNamePlaceholder")}
          />
        </InputGroup>
      </div>
    </FormDialog>
  );
}

"use client";

import { useState } from "react";
import { Info } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { createPushSourceAction } from "@/app/actions/sources";
import { Alert, AlertDescription } from "@/components/ui/alert";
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
  const router = useRouter();
  const [pickedCollectionSlug, setPickedCollectionSlug] = useState(collectionSlug ?? "");
  const [pushName, setPushName] = useState("");
  const [pushSlug, setPushSlug] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // The push source is staged into the working draft, so there is no live id (or
  // ingest endpoint) until promote — we surface only the staged name here.
  const [stagedPushSource, setStagedPushSource] = useState<{ name: string } | null>(null);

  const effectiveSlug = collectionSlug ?? pickedCollectionSlug;

  function close() {
    onOpenChange(false);
    setTimeout(() => {
      if (!collectionSlug) setPickedCollectionSlug("");
      setPushName("");
      setPushSlug("");
      setStagedPushSource(null);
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
      await createPushSourceAction(effectiveSlug, {
        kind: "push",
        name: pushName,
        ...(pushSlug.trim() ? { slug: pushSlug.trim() } : {}),
      });
      setStagedPushSource({ name: pushName });
      toast.success(t("pushToastStaged"));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setSubmitting(false);
    }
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

      {stagedPushSource ? (
        <Alert>
          <Info className="size-4" />
          <AlertDescription className="grid gap-2 text-xs">
            <span>{t("pushStaged", { name: stagedPushSource.name })}</span>
            <span className="text-muted-foreground">{t("pushStagedHelp")}</span>
          </AlertDescription>
        </Alert>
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
      <div className="grid gap-2">
        <Label htmlFor="pushSlug">{t("pushSlugLabel")}</Label>
        <InputGroup>
          <InputGroupInput
            id="pushSlug"
            value={pushSlug}
            onChange={(e) => setPushSlug(e.target.value)}
            placeholder={t("pushSlugPlaceholder")}
          />
        </InputGroup>
        <p className="text-muted-foreground text-[11px]">{t("pushSlugHelp")}</p>
      </div>
    </FormDialog>
  );
}

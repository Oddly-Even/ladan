"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { FileText } from "lucide-react";

import { useRouter } from "@/i18n/navigation";
import { createCuratedSourceAction } from "@/app/actions/sources";
import { CollectionSelect } from "@/components/collection-select";
import type {
  CreatedCollection,
  EmbeddingModelOption,
} from "@/components/inline-collection-create";
import { FormDialog } from "@/components/ui/form-dialog";
import { InputGroup, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import type { AvailableCollection } from "./new-source-dialog";

export function CuratedSourceDialog({
  open,
  onOpenChange,
  collectionSlug,
  availableCollections,
  embeddingModels = [],
  defaultEmbeddingModelId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  collectionSlug?: string;
  availableCollections?: AvailableCollection[];
  embeddingModels?: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
}) {
  const t = useTranslations("Collections.sources.new");
  const router = useRouter();
  const [pickedCollectionSlug, setPickedCollectionSlug] = useState(collectionSlug ?? "");
  const [createdCollections, setCreatedCollections] = useState<AvailableCollection[]>([]);
  const [name, setName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const collectionOptions = [...createdCollections, ...(availableCollections ?? [])];
  const effectiveSlug = collectionSlug ?? pickedCollectionSlug;

  function close() {
    onOpenChange(false);
    setTimeout(() => {
      if (!collectionSlug) setPickedCollectionSlug("");
      setName("");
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
      const source = await createCuratedSourceAction(effectiveSlug, { kind: "curated", name });
      toast.success(t("curatedToastSuccess"));
      close();
      router.push(`/sources/curated/${source.id}`);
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
      title={
        <span className="flex items-center gap-3">
          <span className="bg-brand-muted text-brand-strong grid size-9 shrink-0 place-items-center rounded-lg">
            <FileText className="size-[18px]" strokeWidth={1.75} aria-hidden />
          </span>
          {t("curatedTitle")}
        </span>
      }
      description={t("curatedDescription")}
      onSubmit={onSubmit}
      submitLabel={submitting ? t("submitting") : t("curatedSubmit")}
      submitting={submitting}
      submitDisabled={!effectiveSlug || !name.trim()}
    >
      <div className="grid gap-2">
        <Label htmlFor="curatedName">{t("curatedNameLabel")}</Label>
        <InputGroup>
          <InputGroupInput
            id="curatedName"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("curatedNamePlaceholder")}
          />
        </InputGroup>
        <p className="text-muted-foreground text-[12px] leading-snug">{t("curatedNameHint")}</p>
      </div>

      {!collectionSlug ? (
        <div className="grid gap-2">
          <Label htmlFor="curatedCollection">{t("collectionLabel")}</Label>
          <CollectionSelect
            id="curatedCollection"
            value={pickedCollectionSlug}
            onValueChange={setPickedCollectionSlug}
            collections={collectionOptions}
            onCollectionCreated={(c: CreatedCollection) =>
              setCreatedCollections((prev) => [c, ...prev])
            }
            embeddingModels={embeddingModels}
            defaultEmbeddingModelId={defaultEmbeddingModelId}
          />
          <p className="text-muted-foreground text-[12px] leading-snug">
            {t("curatedCollectionHint")}
          </p>
        </div>
      ) : null}

      {/* OKF explainer: a brand-tinted note with a flowing bold-lead paragraph.
          Hand-built rather than the Callout primitive, whose title/body split
          puts the lead on its own line — here the lead runs inline with the body. */}
      <div className="border-brand-ring bg-brand-muted/60 flex gap-2.5 rounded-xl border px-[18px] py-[15px]">
        <FileText
          className="text-brand-strong mt-0.5 size-4 shrink-0"
          strokeWidth={1.75}
          aria-hidden
        />
        <p className="text-fg-2 text-[13px] leading-[1.5]">
          <span className="text-foreground font-semibold">{t("curatedOkfNoteTitle")}</span>{" "}
          {t("curatedOkfNoteBody")}
        </p>
      </div>
    </FormDialog>
  );
}

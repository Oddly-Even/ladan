"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { MarkdownMark } from "@/app/[locale]/(app)/sources/curated/_components/markdown-mark";
import { createCuratedSourceAction } from "@/app/actions/sources";
import { CollectionSelect } from "@/components/collection-select";
import type {
  CreatedCollection,
  EmbeddingModelOption,
} from "@/components/inline-collection-create";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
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
      icon={
        <span className="bg-brand-muted text-brand-strong grid size-9 place-items-center rounded-lg">
          <MarkdownMark className="w-[22px]" />
        </span>
      }
      title={
        <span className="text-[18px] font-semibold tracking-[-0.01em]">{t("curatedTitle")}</span>
      }
      description={t("curatedDescription")}
      onSubmit={onSubmit}
      submitLabel={submitting ? t("submitting") : t("curatedSubmit")}
      submitting={submitting}
      submitDisabled={!effectiveSlug || !name.trim()}
    >
      <div className="grid gap-2">
        <Label htmlFor="curatedName">{t("curatedNameLabel")}</Label>
        <Input
          id="curatedName"
          required
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder={t("curatedNamePlaceholder")}
        />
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

      {/* OKF explainer framed as the editor's "+++ OKF-metadata" card (same
          brand-red mono header + hint) so the create modal rhymes with the
          editor surface the operator lands on after creating. */}
      <div className="border-border bg-card grid gap-2 rounded-xl border p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-brand-strong font-mono text-[10px] tracking-[0.08em] uppercase">
            +++ {t("curatedOkfMetaTitle")}
          </span>
          <span className="text-muted-foreground text-[12px]">{t("curatedOkfMetaHint")}</span>
        </div>
        <p className="text-fg-2 text-[13px] leading-[1.5]">{t("curatedOkfNoteBody")}</p>
      </div>
    </FormDialog>
  );
}

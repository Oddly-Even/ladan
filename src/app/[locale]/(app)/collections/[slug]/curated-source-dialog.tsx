"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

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
      title={t("curatedTitle")}
      description={t("curatedDescription")}
      onSubmit={onSubmit}
      submitLabel={submitting ? t("submitting") : t("curatedSubmit")}
      submitting={submitting}
      submitDisabled={!effectiveSlug || !name.trim()}
    >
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
        </div>
      ) : null}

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
      </div>
    </FormDialog>
  );
}

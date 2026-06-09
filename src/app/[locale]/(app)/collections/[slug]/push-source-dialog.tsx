"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { createPushSourceAction } from "@/app/actions/sources";
import { CollectionSelect } from "@/components/collection-select";
import type {
  CreatedCollection,
  EmbeddingModelOption,
} from "@/components/inline-collection-create";
import { FormDialog } from "@/components/ui/form-dialog";
import { InputGroup, InputGroupInput } from "@/components/ui/input-group";
import { Label } from "@/components/ui/label";
import type { AvailableCollection } from "./new-source-dialog";

export function PushSourceDialog({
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
  // Collections created inline via the picker, merged ahead of the
  // server-provided list so a freshly-made one is immediately selectable.
  const [createdCollections, setCreatedCollections] = useState<AvailableCollection[]>([]);
  const [pushName, setPushName] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const collectionOptions = [...createdCollections, ...(availableCollections ?? [])];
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
          <CollectionSelect
            id="pushCollection"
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

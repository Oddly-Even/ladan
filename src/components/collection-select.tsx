"use client";

import { useState } from "react";
import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  InlineCollectionCreate,
  type CreatedCollection,
  type EmbeddingModelOption,
} from "@/components/inline-collection-create";

/** Sentinel for the "no knowledge space" choice (web sources may stay orphaned). */
export const NO_COLLECTION_VALUE = "__none__";
/** Sentinel for the "create a new knowledge space" affordance. */
const CREATE_COLLECTION_VALUE = "__create__";

export type CollectionOption = { slug: string; name: string; embeddingModelName?: string };

/**
 * One shared knowledge-collection picker for every "add a source" flow. On top
 * of the plain `<Select>` it offers an inline "create knowledge space" action:
 * choosing it swaps the trigger for an inline create form *in place* (never a
 * stacked dialog, since these flows are already modals). On create, the new
 * collection is reported up via `onCollectionCreated` and auto-selected.
 */
export function CollectionSelect({
  id,
  value,
  onValueChange,
  collections,
  onCollectionCreated,
  allowNone = false,
  embeddingModels,
  defaultEmbeddingModelId,
}: {
  id?: string;
  value: string;
  onValueChange: (slug: string) => void;
  collections: CollectionOption[];
  onCollectionCreated: (c: CreatedCollection) => void;
  allowNone?: boolean;
  embeddingModels: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
}) {
  const t = useTranslations("Collections.sources.new");
  const tInline = useTranslations("Collections.inlineCreate");
  const [creating, setCreating] = useState(false);

  if (creating) {
    return (
      <InlineCollectionCreate
        embeddingModels={embeddingModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
        onCreated={(c) => {
          onCollectionCreated(c);
          onValueChange(c.slug);
          setCreating(false);
        }}
        onCancel={() => setCreating(false)}
      />
    );
  }

  return (
    <Select
      value={value}
      onValueChange={(v) => {
        if (!v) return;
        if (v === CREATE_COLLECTION_VALUE) {
          setCreating(true);
          return;
        }
        onValueChange(v);
      }}
    >
      <SelectTrigger id={id} className="w-full">
        <SelectValue placeholder={t("collectionPlaceholder")}>
          {(v: unknown) => {
            if (v === NO_COLLECTION_VALUE) return t("collectionNoneLabel");
            const match = collections.find((c) => c.slug === v);
            return match ? match.name : t("collectionPlaceholder");
          }}
        </SelectValue>
      </SelectTrigger>
      <SelectContent>
        {collections.map((c) => (
          <SelectItem key={c.slug} value={c.slug}>
            {c.name}
          </SelectItem>
        ))}
        {allowNone ? (
          <SelectItem value={NO_COLLECTION_VALUE}>{t("collectionNoneLabel")}</SelectItem>
        ) : null}
        <SelectSeparator />
        <SelectItem value={CREATE_COLLECTION_VALUE}>
          <Plus strokeWidth={1.75} />
          {tInline("createOption")}
        </SelectItem>
      </SelectContent>
    </Select>
  );
}

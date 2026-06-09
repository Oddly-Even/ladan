"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Link } from "@/i18n/navigation";
import { createCollectionAction } from "@/app/actions/collections";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

export type EmbeddingModelOption = { id: string; name: string; providerLabel: string };

export type CreatedCollection = { slug: string; name: string; embeddingModelName?: string };

function groupByProvider(models: EmbeddingModelOption[]): [string, EmbeddingModelOption[]][] {
  const map = new Map<string, EmbeddingModelOption[]>();
  for (const m of models) {
    const list = map.get(m.providerLabel) ?? [];
    list.push(m);
    map.set(m.providerLabel, list);
  }
  return Array.from(map.entries());
}

/**
 * The knowledge-collection create form, detached from any dialog or navigation
 * so it can be embedded inline inside flows that are themselves already modals
 * (add web source, add push source, link crawl → collection). It owns its own
 * submission and hands the freshly-created collection back via `onCreated` —
 * the caller decides whether to select it, check it, or navigate.
 *
 * It is rendered inside an outer `<form>` in some callers, so it must not be a
 * `<form>` itself (nested forms are invalid). The "create" button is a plain
 * button and Enter inside a field is intercepted to create here rather than
 * submitting the surrounding form.
 */
export function InlineCollectionCreate({
  embeddingModels,
  defaultEmbeddingModelId,
  onCreated,
  onCancel,
}: {
  embeddingModels: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
  onCreated: (c: CreatedCollection) => void;
  onCancel: () => void;
}) {
  const t = useTranslations("Collections.newDialog");
  const tInline = useTranslations("Collections.inlineCreate");
  const tCommon = useTranslations("Common");
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [modelId, setModelId] = useState(defaultEmbeddingModelId ?? "");
  const [submitting, setSubmitting] = useState(false);

  const canSubmit = Boolean(name.trim() && slug.trim() && modelId) && !submitting;

  async function submit() {
    if (!canSubmit) return;
    setSubmitting(true);
    try {
      // Creating a collection ensures its embedding model's universal MCP
      // endpoint server-side (idempotent, shared across the model's collections).
      const result = await createCollectionAction({ slug, name, embeddingModelId: modelId });
      const embeddingModelName = embeddingModels.find((m) => m.id === modelId)?.name;
      toast.success(t("toastSuccess"));
      onCreated({
        slug: result.collection.slug,
        name: result.collection.name,
        embeddingModelName,
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setSubmitting(false);
    }
  }

  // Enter inside a field creates the collection instead of submitting the
  // surrounding source/link form.
  function onKeyDown(e: React.KeyboardEvent) {
    if (e.key === "Enter") {
      e.preventDefault();
      e.stopPropagation();
      void submit();
    }
  }

  return (
    <div className="bg-muted/40 grid gap-3 rounded-lg border p-3" onKeyDown={onKeyDown}>
      <p className="text-sm font-medium">{tInline("heading")}</p>

      {embeddingModels.length === 0 ? (
        <div className="grid gap-3">
          <p className="text-muted-foreground text-sm">{tInline("noModelsTitle")}</p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
              {tCommon("cancel")}
            </Button>
            <Button type="button" size="sm" render={<Link href="/providers" />}>
              {tInline("noModelsLink")}
            </Button>
          </div>
        </div>
      ) : (
        <>
          <div className="grid gap-2">
            <Label htmlFor="inline-collection-name">{t("nameLabel")}</Label>
            <Input
              id="inline-collection-name"
              autoFocus
              placeholder={t("namePlaceholder")}
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="inline-collection-slug">{t("slugLabel")}</Label>
            <Input
              id="inline-collection-slug"
              pattern="^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$"
              placeholder={t("slugPlaceholder")}
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="inline-collection-model">{t("modelLabel")}</Label>
            <Select value={modelId} onValueChange={(v) => v && setModelId(v)}>
              <SelectTrigger
                id="inline-collection-model"
                className="w-full min-w-0 overflow-hidden"
              >
                <SelectValue placeholder={t("modelPlaceholder")}>
                  {(value: unknown) =>
                    embeddingModels.find((m) => m.id === value)?.name ?? t("modelPlaceholder")
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {groupByProvider(embeddingModels).map(([provider, models]) => (
                  <SelectGroup key={provider}>
                    <SelectLabel>{provider}</SelectLabel>
                    {models.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.name}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={onCancel}>
              {tCommon("cancel")}
            </Button>
            <Button type="button" size="sm" onClick={() => void submit()} disabled={!canSubmit}>
              {submitting ? t("creating") : t("create")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

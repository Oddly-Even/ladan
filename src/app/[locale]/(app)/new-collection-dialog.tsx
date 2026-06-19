"use client";

/**
 * The plain knowledge-space creator — surfaced as "Ny kunskapsyta" on the
 * Kunskapsytor page. A focused artifact action: name + slug + embedding model,
 * sources are added afterward on the collection page. The outcome-led "build a
 * full package from a goal" flow is a separate concept (the goal funnel /
 * package builder), reached from the dashboard and from the caret attached to
 * this button by `GoalFunnelSplitButton` — not from inside this dialog.
 */
import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { FormDialog } from "@/components/ui/form-dialog";
import { Button } from "@/components/ui/button";
import { FieldError } from "@/components/ui/field-error";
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
import { createCollectionAction } from "@/app/actions/collections";

type EmbeddingModelOption = {
  id: string;
  name: string;
  providerLabel: string;
};

/** Mirrors the server-side slug constraint; surfaced inline before submit. */
const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/;

function groupByProvider(models: EmbeddingModelOption[]): [string, EmbeddingModelOption[]][] {
  const map = new Map<string, EmbeddingModelOption[]>();
  for (const m of models) {
    const list = map.get(m.providerLabel) ?? [];
    list.push(m);
    map.set(m.providerLabel, list);
  }
  return Array.from(map.entries());
}

export function NewCollectionDialog({
  availableModels,
  defaultEmbeddingModelId,
}: {
  availableModels: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
}) {
  const t = useTranslations("Collections.newDialog");
  const [manualOpen, setManualOpen] = useState(false);
  const noModels = availableModels.length === 0;

  return (
    <>
      <Button type="button" disabled={noModels} onClick={() => setManualOpen(true)}>
        {t("openButton")}
      </Button>

      <ManualCollectionDialog
        open={manualOpen}
        onOpenChange={setManualOpen}
        availableModels={availableModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
      />
    </>
  );
}

/** The manual "blank collection" form — controlled by the create menu. */
function ManualCollectionDialog({
  open,
  onOpenChange,
  availableModels,
  defaultEmbeddingModelId,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  availableModels: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
}) {
  const router = useRouter();
  const t = useTranslations("Collections.newDialog");
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [modelId, setModelId] = useState(defaultEmbeddingModelId ?? "");
  const [slugError, setSlugError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  function close() {
    onOpenChange(false);
    setTimeout(() => {
      setSlug("");
      setName("");
      setModelId(defaultEmbeddingModelId ?? "");
      setSlugError(null);
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!SLUG_RE.test(slug)) {
      setSlugError(t("slugInvalid"));
      return;
    }
    setSlugError(null);
    setSubmitting(true);
    try {
      // Creating a collection also mints its paired knowledge MCP
      // endpoint server-side (idempotent, shared across the model's collections).
      const result = await createCollectionAction({
        slug,
        name,
        embeddingModelId: modelId,
      });
      toast.success(t("toastSuccess"));
      router.push(`/collections/${result.collection.slug}`);
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <FormDialog
      open={open}
      onOpenChange={(o) => (o ? onOpenChange(o) : close())}
      title={t("title")}
      description={t("description")}
      onSubmit={onSubmit}
      submitLabel={submitting ? t("creating") : t("create")}
      submitting={submitting}
      submitDisabled={!slug || !name || !modelId}
    >
      <div className="grid gap-2">
        <Label htmlFor="name">{t("nameLabel")}</Label>
        <Input
          id="name"
          required
          placeholder={t("namePlaceholder")}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="slug">{t("slugLabel")}</Label>
        <Input
          id="slug"
          required
          placeholder={t("slugPlaceholder")}
          value={slug}
          aria-invalid={slugError ? true : undefined}
          aria-describedby={slugError ? "slug-error" : undefined}
          onChange={(e) => {
            setSlug(e.target.value);
            if (slugError) setSlugError(null);
          }}
        />
        <FieldError id="slug-error" message={slugError} />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="model">{t("modelLabel")}</Label>
        <Select value={modelId} onValueChange={(v) => v && setModelId(v)} required>
          <SelectTrigger id="model" className="w-full min-w-0 overflow-hidden">
            <SelectValue placeholder={t("modelPlaceholder")}>
              {(value: unknown) => {
                const selected = availableModels.find((m) => m.id === value);
                return selected?.name ?? t("modelPlaceholder");
              }}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            {groupByProvider(availableModels).map(([provider, models]) => (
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
    </FormDialog>
  );
}

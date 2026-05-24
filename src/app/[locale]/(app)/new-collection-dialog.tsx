"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createCollectionAction } from "@/app/actions/collections";

type EmbeddingModelOption = {
  id: string;
  name: string;
  modelName: string;
  dim: number;
};

export function NewCollectionDialog({
  availableModels,
  defaultEmbeddingModelId,
}: {
  availableModels: EmbeddingModelOption[];
  /**
   * Pre-selects this model in the dropdown. Pass the id of the row flagged
   * `is_default = true` so operators don't have to pick every time. The
   * server-side fallback would still kick in if this is absent, but
   * pre-filling the UI keeps the chosen model visible before submit.
   */
  defaultEmbeddingModelId?: string;
}) {
  const router = useRouter();
  const t = useTranslations("Collections.newDialog");
  const tCommon = useTranslations("Common");
  const [open, setOpen] = useState(false);
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [modelId, setModelId] = useState(defaultEmbeddingModelId ?? "");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setSlug("");
      setName("");
      setModelId(defaultEmbeddingModelId ?? "");
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await createCollectionAction({ slug, name, embeddingModelId: modelId });
      toast.success(t("toastSuccess"));
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastErrorFallback"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)} disabled={availableModels.length === 0}>
        {t("openButton")}
      </Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("title")}</DialogTitle>
            <DialogDescription>
              {t.rich("description", { strong: (c) => <strong>{c}</strong> })}
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onSubmit} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="slug">{t("slugLabel")}</Label>
              <Input
                id="slug"
                required
                pattern="^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$"
                placeholder="sundsvall-public"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="name">{t("nameLabel")}</Label>
              <Input
                id="name"
                required
                placeholder="Sundsvall public web"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="model">{t("modelLabel")}</Label>
              <Select value={modelId} onValueChange={(v) => v && setModelId(v)} required>
                <SelectTrigger id="model">
                  <SelectValue placeholder={t("modelPlaceholder")}>
                    {(value: unknown) => {
                      const selected = availableModels.find((m) => m.id === value);
                      if (!selected) return t("modelPlaceholder");
                      return (
                        <>
                          {selected.name}{" "}
                          <span className="text-muted-foreground">
                            · {selected.modelName} · {t("dim", { dim: selected.dim })}
                          </span>
                        </>
                      );
                    }}
                  </SelectValue>
                </SelectTrigger>
                <SelectContent>
                  {availableModels.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name}{" "}
                      <span className="text-muted-foreground">
                        · {m.modelName} · {t("dim", { dim: m.dim })}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={close}>
                {tCommon("cancel")}
              </Button>
              <Button type="submit" disabled={submitting || !slug || !name || !modelId}>
                {submitting ? t("creating") : t("create")}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

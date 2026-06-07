"use client";

import { useState } from "react";
import { useRouter } from "@/i18n/navigation";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { Button } from "@/components/ui/button";
import { FormDialog } from "@/components/ui/form-dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { EmbeddingModelOption } from "@/lib/eval/store";
import type { MatchGrain } from "@/lib/eval/types";
import { createEvalSetAction } from "@/app/actions/evaluations";

export function NewEvalSetDialog({
  embeddingModels,
  openButtonLabel,
}: {
  embeddingModels: EmbeddingModelOption[];
  openButtonLabel: string;
}) {
  const router = useRouter();
  const t = useTranslations("Evaluations.newSetDialog");
  const tCommon = useTranslations("Common");
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [embeddingModelId, setEmbeddingModelId] = useState("");
  const [matchGrain, setMatchGrain] = useState<MatchGrain>("document");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setName("");
      setDescription("");
      setEmbeddingModelId("");
      setMatchGrain("document");
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const created = await createEvalSetAction({
        embeddingModelId,
        name,
        description: description.trim() || null,
        matchGrain,
      });
      toast.success(t("toastSuccess"));
      router.push(`/evaluations/${created.id}`);
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastError"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)} disabled={embeddingModels.length === 0}>
        {openButtonLabel}
      </Button>
      <FormDialog
        open={open}
        onOpenChange={(o) => (o ? setOpen(o) : close())}
        title={t("title")}
        description={t("description")}
        onSubmit={onSubmit}
        submitLabel={submitting ? tCommon("saving") : t("create")}
        submitting={submitting}
        submitDisabled={!name || !embeddingModelId}
      >
        <div className="grid gap-2">
          <Label htmlFor="set-name">{t("nameLabel")}</Label>
          <Input
            id="set-name"
            required
            placeholder={t("namePlaceholder")}
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="set-model">{t("modelLabel")}</Label>
          <Select
            value={embeddingModelId}
            onValueChange={(v) => v && setEmbeddingModelId(v)}
            required
          >
            <SelectTrigger id="set-model" className="w-full">
              <SelectValue placeholder={t("modelPlaceholder")}>
                {(value: unknown) =>
                  embeddingModels.find((m) => m.id === value)?.name ?? t("modelPlaceholder")
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {embeddingModels.map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-[11px]">{t("modelHint")}</p>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="set-grain">{t("grainLabel")}</Label>
          <Select value={matchGrain} onValueChange={(v) => v && setMatchGrain(v as MatchGrain)}>
            <SelectTrigger id="set-grain" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="document">{t("grain.document")}</SelectItem>
              <SelectItem value="chunk">{t("grain.chunk")}</SelectItem>
            </SelectContent>
          </Select>
          <p className="text-muted-foreground text-[11px]">{t(`grainHint.${matchGrain}`)}</p>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="set-description">{t("descriptionLabel")}</Label>
          <Textarea
            id="set-description"
            rows={2}
            placeholder={t("descriptionPlaceholder")}
            value={description}
            onChange={(e) => setDescription(e.target.value)}
          />
        </div>
      </FormDialog>
    </>
  );
}

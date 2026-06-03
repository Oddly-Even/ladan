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
import type { CollectionOption } from "@/lib/eval/store";
import type { MatchGrain } from "@/lib/eval/types";
import { createEvalSetAction } from "@/app/actions/evaluations";

export function NewEvalSetDialog({
  collections,
  openButtonLabel,
}: {
  collections: CollectionOption[];
  openButtonLabel: string;
}) {
  const router = useRouter();
  const t = useTranslations("Evaluations.newSetDialog");
  const tCommon = useTranslations("Common");
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [collectionId, setCollectionId] = useState("");
  const [matchGrain, setMatchGrain] = useState<MatchGrain>("document");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setName("");
      setDescription("");
      setCollectionId("");
      setMatchGrain("document");
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const created = await createEvalSetAction({
        collectionId,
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
      <Button onClick={() => setOpen(true)} disabled={collections.length === 0}>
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
        submitDisabled={!name || !collectionId}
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
          <Label htmlFor="set-collection">{t("collectionLabel")}</Label>
          <Select value={collectionId} onValueChange={(v) => v && setCollectionId(v)} required>
            <SelectTrigger id="set-collection" className="w-full">
              <SelectValue placeholder={t("collectionPlaceholder")}>
                {(value: unknown) =>
                  collections.find((c) => c.id === value)?.name ?? t("collectionPlaceholder")
                }
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {collections.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.name}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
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

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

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
import { updateCompletionModelAction } from "@/app/actions/providers";
import { PRICING_CURRENCIES } from "@/lib/schemas/embedding-model";
import { formatPriceForInput } from "./format-price";

export type EditableCompletionModel = {
  id: string;
  name: string;
  modelName: string;
  pricingCurrency: string | null;
  inputPricePerMillion: string | null;
  outputPricePerMillion: string | null;
  cachedInputPricePerMillion: string | null;
};

export function EditCompletionModelDialog(props: {
  model: EditableCompletionModel;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { model, open, onOpenChange } = props;
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {open ? <EditCompletionModelForm key={model.id} {...props} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function EditCompletionModelForm({
  model,
  onOpenChange,
}: {
  model: EditableCompletionModel;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("Providers.completion");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [name, setName] = useState(model.name);
  const [pricingCurrency, setPricingCurrency] = useState<string>(model.pricingCurrency ?? "USD");
  const [inputPrice, setInputPrice] = useState<string>(
    formatPriceForInput(model.inputPricePerMillion),
  );
  const [outputPrice, setOutputPrice] = useState<string>(
    formatPriceForInput(model.outputPricePerMillion),
  );
  const [cachedInputPrice, setCachedInputPrice] = useState<string>(
    formatPriceForInput(model.cachedInputPricePerMillion),
  );
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const patch: Record<string, unknown> = {};
      if (name !== model.name) patch.name = name;

      // Pricing block: input + output are all-or-nothing (server-side Zod
      // refine matches). If both are blank → clear all three to null. If
      // either is partially filled, let the server return a validation
      // error so the operator sees the explicit constraint message.
      // Normalize the stored values before comparing so a no-op open + save
      // doesn't churn the row (DB stores numeric(18,8) with padded zeros).
      const nextInput = inputPrice.trim() || null;
      const nextOutput = outputPrice.trim() || null;
      const nextCached = cachedInputPrice.trim() || null;
      const anySet = nextInput || nextOutput || nextCached;
      const nextCurrency = anySet ? pricingCurrency : null;

      const trimmedInput = formatPriceForInput(model.inputPricePerMillion) || null;
      const trimmedOutput = formatPriceForInput(model.outputPricePerMillion) || null;
      const trimmedCached = formatPriceForInput(model.cachedInputPricePerMillion) || null;

      if (nextCurrency !== model.pricingCurrency) patch.pricingCurrency = nextCurrency;
      if (nextInput !== trimmedInput) patch.inputPricePerMillion = nextInput;
      if (nextOutput !== trimmedOutput) patch.outputPricePerMillion = nextOutput;
      if (nextCached !== trimmedCached) patch.cachedInputPricePerMillion = nextCached;

      if (Object.keys(patch).length === 0) {
        toast.info(t("toastNothingChanged"));
        onOpenChange(false);
        return;
      }
      await updateCompletionModelAction(model.id, patch);
      toast.success(t("toastUpdated"));
      router.refresh();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastUpdateFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{t("editTitle")}</DialogTitle>
        <DialogDescription>
          {t.rich("editDescription", {
            modelName: model.modelName,
            code: (chunks) => <code className="font-mono">{chunks}</code>,
          })}
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={onSubmit} className="grid gap-4">
        <div className="grid gap-2">
          <Label htmlFor="edit-completion-name">{t("displayNameLabel")}</Label>
          <Input
            id="edit-completion-name"
            required
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </div>

        <div className="grid gap-2">
          <Label>{t("pricingLabel")}</Label>
          <div className="grid grid-cols-[6rem_1fr_1fr] gap-2">
            <Select value={pricingCurrency} onValueChange={(v) => v && setPricingCurrency(v)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PRICING_CURRENCIES.map((c) => (
                  <SelectItem key={c} value={c}>
                    {c}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Input
              type="text"
              inputMode="decimal"
              placeholder={t("inputPricePlaceholder")}
              aria-label={t("inputPriceAria")}
              value={inputPrice}
              onChange={(e) => setInputPrice(e.target.value)}
            />
            <Input
              type="text"
              inputMode="decimal"
              placeholder={t("outputPricePlaceholder")}
              aria-label={t("outputPriceAria")}
              value={outputPrice}
              onChange={(e) => setOutputPrice(e.target.value)}
            />
          </div>
          <Input
            type="text"
            inputMode="decimal"
            placeholder={t("cachedInputPlaceholder")}
            aria-label={t("cachedInputAria")}
            value={cachedInputPrice}
            onChange={(e) => setCachedInputPrice(e.target.value)}
          />
          <p className="text-muted-foreground text-xs">{t("editPricingHelp")}</p>
        </div>

        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            {tCommon("cancel")}
          </Button>
          <Button type="submit" disabled={submitting || !name}>
            {submitting ? tCommon("saving") : tCommon("save")}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

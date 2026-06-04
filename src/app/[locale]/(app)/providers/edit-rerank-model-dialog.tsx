"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

import {
  Dialog,
  DialogContent,
  DialogDescription,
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
import { Switch } from "@/components/ui/switch";
import { setRerankModelDefaultAction, updateRerankModelAction } from "@/app/actions/providers";
import { PRICING_CURRENCIES } from "@/lib/schemas/embedding-model";

export type EditableRerankModel = {
  id: string;
  name: string;
  modelName: string;
  maxInputTokens: number | null;
  pricingCurrency: string | null;
  inputPricePerMillion: string | null;
};

/** Strip trailing zeros so the editable field shows "2" not "2.00000000". */
function formatPriceForInput(v: string | null): string {
  if (v == null) return "";
  return v.includes(".") ? v.replace(/0+$/, "").replace(/\.$/, "") : v;
}

export function EditRerankModelDialog({
  model,
  open,
  onOpenChange,
}: {
  model: EditableRerankModel & { isDefault: boolean };
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("Providers.rerank");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [settingDefault, setSettingDefault] = useState(false);
  const [name, setName] = useState(model.name);
  const [maxInputTokens, setMaxInputTokens] = useState<string>(
    model.maxInputTokens != null ? String(model.maxInputTokens) : "",
  );
  const [pricingCurrency, setPricingCurrency] = useState<string>(model.pricingCurrency ?? "SEK");
  const [price, setPrice] = useState<string>(formatPriceForInput(model.inputPricePerMillion));
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const nextPrice = price.trim() || null;
      const nextCurrency = nextPrice ? pricingCurrency : null;
      const trimmedMaxTokens = maxInputTokens.trim();
      const nextMaxTokens = trimmedMaxTokens ? Number(trimmedMaxTokens) : null;
      const patch: {
        name?: string;
        maxInputTokens?: number | null;
        pricingCurrency?: string | null;
        inputPricePerMillion?: string | null;
      } = {};
      if (name !== model.name) patch.name = name;
      if (nextMaxTokens !== model.maxInputTokens) patch.maxInputTokens = nextMaxTokens;
      if (nextCurrency !== model.pricingCurrency) patch.pricingCurrency = nextCurrency;
      if (nextPrice !== formatPriceForInput(model.inputPricePerMillion))
        patch.inputPricePerMillion = nextPrice;

      if (Object.keys(patch).length === 0) {
        toast.info(t("toastNothingChanged"));
        onOpenChange(false);
        return;
      }
      await updateRerankModelAction(model.id, patch);
      toast.success(t("toastUpdated"));
      router.refresh();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastUpdateFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  // Default is exclusive and set-only — toggling on promotes this model; there
  // is no "un-default". Fires the dedicated action immediately, independent of
  // the form's Save button.
  async function onSetDefault() {
    if (model.isDefault || settingDefault) return;
    setSettingDefault(true);
    try {
      await setRerankModelDefaultAction(model.id);
      toast.success(t("row.toastSetDefault", { name: model.name }));
      router.refresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("row.toastSetDefaultFailed"));
    } finally {
      setSettingDefault(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t("editTitle")}</DialogTitle>
          <DialogDescription>{t("editDescription")}</DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid gap-4">
          <div className="flex items-center justify-between gap-4">
            <div className="grid gap-0.5">
              <Label htmlFor="rm-edit-default">{t("row.setDefault")}</Label>
              <p className="text-muted-foreground text-xs">{t("setDefaultHelp")}</p>
            </div>
            <Switch
              id="rm-edit-default"
              checked={model.isDefault}
              disabled={model.isDefault || settingDefault}
              onCheckedChange={(checked) => {
                if (checked) void onSetDefault();
              }}
            />
          </div>
          <div className="grid gap-1">
            <Label className="text-muted-foreground text-xs">{t("wireModelLabel")}</Label>
            <div className="border-border bg-muted/30 rounded-md border px-2.5 py-1.5 font-mono text-sm">
              {model.modelName}
            </div>
          </div>

          <div className="grid gap-2">
            <Label htmlFor="rm-edit-name">{t("displayNameLabel")}</Label>
            <Input
              id="rm-edit-name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </div>

          <div className="grid gap-2">
            <Label htmlFor="rm-edit-max-tokens">{t("maxTokensLabel")}</Label>
            <Input
              id="rm-edit-max-tokens"
              type="text"
              inputMode="numeric"
              placeholder={t("maxTokensPlaceholder")}
              value={maxInputTokens}
              onChange={(e) => setMaxInputTokens(e.target.value)}
            />
            <p className="text-muted-foreground text-[11px]">{t("maxTokensHelp")}</p>
          </div>

          <div className="grid gap-2">
            <Label>{t("pricingLabel")}</Label>
            <div className="grid grid-cols-[6rem_1fr] gap-2">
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
                placeholder={t("pricePlaceholder")}
                aria-label={t("priceAria")}
                value={price}
                onChange={(e) => setPrice(e.target.value)}
              />
            </div>
            <p className="text-muted-foreground text-[11px]">{t("editPricingHelp")}</p>
          </div>

          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              {tCommon("cancel")}
            </Button>
            <Button type="submit" disabled={submitting || !name}>
              {submitting ? tCommon("saving") : tCommon("save")}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";
import { Pencil, Plus } from "lucide-react";

import { CapScopeIcon } from "@/components/model-kind-icon";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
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
import { deleteCostCapAction, upsertCostCapAction } from "@/app/actions/cost-caps";
import { PRICING_CURRENCIES } from "@/lib/schemas/embedding-model";
import type { CapScope } from "@/lib/usage/cost-caps-core";

export type EditableCostCap = {
  amount: number;
  currency: string;
  enabled: boolean;
};

/** Strip trailing zeros so the editable field shows "2" not "2.00000000". */
function formatAmountForInput(v: number): string {
  return String(v);
}

/**
 * Trigger button + dialog for one (scope, currency) rolling-30-day cost
 * cap. `cap` null means create mode (the trigger reads "Set cap", or a bare
 * plus icon when `compact`). Currency is part of the cap's identity, so it
 * is locked while editing — remove and re-add to move a cap to another
 * currency.
 */
export function CostCapEditButton({
  scope,
  cap,
  defaultCurrency,
  compact = false,
}: {
  scope: CapScope;
  cap: EditableCostCap | null;
  defaultCurrency: string;
  compact?: boolean;
}) {
  const t = useTranslations("Costs");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [amount, setAmount] = useState(cap ? formatAmountForInput(cap.amount) : "");
  const [currency, setCurrency] = useState(cap?.currency ?? defaultCurrency);
  const [enabled, setEnabled] = useState(cap?.enabled ?? true);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      // Swedish keyboards produce decimal commas — normalize before parsing.
      await upsertCostCapAction({
        scope,
        amount: amount.trim().replace(",", "."),
        currency,
        enabled,
      });
      toast.success(t("dialog.toastSaved"));
      router.refresh();
      setOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("dialog.toastSaveFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  async function onRemove() {
    if (!cap) return;
    setSubmitting(true);
    try {
      await deleteCostCapAction({ scope, currency: cap.currency });
      toast.success(t("dialog.toastRemoved"));
      router.refresh();
      setOpen(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("dialog.toastRemoveFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      {cap ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("dialog.editAria", { scope: t(`scope.${scope}`) })}
          onClick={() => setOpen(true)}
        >
          <Pencil className="size-4" />
        </Button>
      ) : compact ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label={t("setCap")}
          onClick={() => setOpen(true)}
        >
          <Plus className="size-4" />
        </Button>
      ) : (
        <Button type="button" variant="outline" size="sm" onClick={() => setOpen(true)}>
          <Plus />
          {t("setCap")}
        </Button>
      )}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CapScopeIcon
                scope={scope}
                className="text-muted-foreground size-4"
                strokeWidth={1.5}
              />
              {t("dialog.title", { scope: t(`scope.${scope}`) })}
            </DialogTitle>
            <DialogDescription>{t("dialog.description")}</DialogDescription>
          </DialogHeader>
          <form onSubmit={onSubmit} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor={`cap-amount-${scope}-${cap?.currency ?? "new"}`}>
                {t("dialog.amountLabel")}
              </Label>
              <div className="grid grid-cols-[1fr_6rem] gap-2">
                <Input
                  id={`cap-amount-${scope}-${cap?.currency ?? "new"}`}
                  required
                  type="text"
                  inputMode="decimal"
                  placeholder={t("dialog.amountPlaceholder")}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                />
                {/* Currency is the cap's identity — locked in edit mode. */}
                <Select
                  value={currency}
                  onValueChange={(v) => v && setCurrency(v)}
                  disabled={cap !== null}
                >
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
              </div>
              <p className="text-muted-foreground text-[11px]">{t("dialog.amountHelp")}</p>
            </div>

            <div className="flex items-center justify-between gap-4">
              <div className="grid gap-0.5">
                <Label htmlFor={`cap-enabled-${scope}-${cap?.currency ?? "new"}`}>
                  {t("dialog.enabledLabel")}
                </Label>
                <p className="text-muted-foreground text-xs">{t("dialog.enabledHelp")}</p>
              </div>
              <Switch
                id={`cap-enabled-${scope}-${cap?.currency ?? "new"}`}
                checked={enabled}
                onCheckedChange={(checked) => setEnabled(checked === true)}
              />
            </div>

            <div className="flex justify-end gap-2">
              {cap ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="text-destructive mr-auto"
                  disabled={submitting}
                  onClick={onRemove}
                >
                  {t("dialog.remove")}
                </Button>
              ) : null}
              <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
                {tCommon("cancel")}
              </Button>
              <Button type="submit" disabled={submitting || !amount.trim()}>
                {submitting ? tCommon("saving") : tCommon("save")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

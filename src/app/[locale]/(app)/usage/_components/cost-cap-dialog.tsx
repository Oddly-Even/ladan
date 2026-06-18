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
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import { deleteCostCapAction, upsertCostCapAction } from "@/app/actions/cost-caps";
import { PRICING_CURRENCIES } from "@/lib/schemas/embedding-model";
import type { CapScope } from "@/lib/usage/cost-caps-core";

export type EditableCostCap = {
  amount: number;
  currency: string;
  warnAt80: boolean;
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
 * currency. Any configured cap enforces; `warnAt80` only governs the in-app
 * early warning.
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
  const [warnAt80, setWarnAt80] = useState(cap?.warnAt80 ?? true);
  const [submitting, setSubmitting] = useState(false);

  const scopeLabel = t(`scope.${scope}`);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      // Swedish keyboards produce decimal commas — normalize before parsing.
      await upsertCostCapAction({
        scope,
        amount: amount.trim().replace(",", "."),
        currency,
        warnAt80,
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
          aria-label={t("dialog.editAria", { scope: scopeLabel })}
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
        <DialogContent className="gap-4 sm:max-w-md">
          <DialogHeader className="gap-2">
            <DialogTitle className="font-heading text-[22px] font-bold tracking-[-0.015em]">
              {t("dialog.title")}
            </DialogTitle>
            <DialogDescription className="flex flex-wrap items-center gap-1.5">
              {t("dialog.appliesTo")}
              <span className="border-border text-foreground inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 font-mono text-[12px]">
                <CapScopeIcon scope={scope} className="size-3.5" strokeWidth={1.5} />
                {scopeLabel}
              </span>
              {t("dialog.rollingNote")}
            </DialogDescription>
          </DialogHeader>

          <form onSubmit={onSubmit} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor={`cap-amount-${scope}-${cap?.currency ?? "new"}`}>
                {t("dialog.capLabel")}
              </Label>
              <div className="grid grid-cols-[5.5rem_1fr] gap-2">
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
                <Input
                  id={`cap-amount-${scope}-${cap?.currency ?? "new"}`}
                  required
                  type="text"
                  inputMode="decimal"
                  placeholder={t("dialog.amountPlaceholder")}
                  value={amount}
                  onChange={(e) => setAmount(e.target.value)}
                  autoFocus
                />
              </div>
              <p className="text-muted-foreground text-[12px] leading-relaxed">
                {t("dialog.amountHelp")}
              </p>
            </div>

            <Separator />

            <div className="flex items-start justify-between gap-4">
              <div className="grid gap-0.5">
                <Label
                  htmlFor={`cap-warn-${scope}-${cap?.currency ?? "new"}`}
                  className="font-medium"
                >
                  {t("dialog.warnLabel")}
                </Label>
                <p className="text-muted-foreground text-[12px] leading-relaxed">
                  {t("dialog.warnHelp")}
                </p>
              </div>
              <Switch
                id={`cap-warn-${scope}-${cap?.currency ?? "new"}`}
                checked={warnAt80}
                onCheckedChange={(checked) => setWarnAt80(checked === true)}
              />
            </div>

            <Separator />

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
                {submitting ? tCommon("saving") : t("dialog.save")}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

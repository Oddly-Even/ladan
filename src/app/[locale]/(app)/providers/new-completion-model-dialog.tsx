"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useTranslations } from "next-intl";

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
import { createCompletionModelAction } from "@/app/actions/providers";
import { PRICING_CURRENCIES } from "@/lib/schemas/embedding-model";

/**
 * Form body for registering a new chat/completion model.
 *
 * Owns its own state but not the surrounding Dialog/Button — the parent
 * (NewModelDialog) handles open/close + the trigger.
 */
export function NewCompletionModelForm({
  credentials,
  defaultCredentialId,
  onSuccess,
  onCancel,
}: {
  credentials: { id: string; label: string; kind: string }[];
  defaultCredentialId?: string;
  onSuccess: () => void;
  onCancel: () => void;
}) {
  const t = useTranslations("Providers.completion");
  const tCommon = useTranslations("Common");
  const router = useRouter();
  const [name, setName] = useState("");
  const [providerCredentialId, setProviderCredentialId] = useState(defaultCredentialId ?? "");
  const [modelName, setModelName] = useState("");
  const [pricingCurrency, setPricingCurrency] = useState<string>("USD");
  const [inputPrice, setInputPrice] = useState<string>("");
  const [outputPrice, setOutputPrice] = useState<string>("");
  const [cachedInputPrice, setCachedInputPrice] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);

  const lockedCredential = defaultCredentialId
    ? credentials.find((c) => c.id === defaultCredentialId)
    : null;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      // Pricing block matches the edit dialog: input + output are
      // all-or-nothing, cached-input is independently optional. The
      // server-side Zod refine enforces the same shape so a partially
      // filled state returns a validation error the user can see.
      const nextInput = inputPrice.trim() || null;
      const nextOutput = outputPrice.trim() || null;
      const nextCached = cachedInputPrice.trim() || null;
      const anySet = nextInput || nextOutput || nextCached;
      await createCompletionModelAction({
        name,
        providerCredentialId,
        modelName,
        pricingCurrency: anySet ? pricingCurrency : null,
        inputPricePerMillion: nextInput,
        outputPricePerMillion: nextOutput,
        cachedInputPricePerMillion: nextCached,
      });
      toast.success(t("toastRegistered"));
      router.refresh();
      onSuccess();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t("toastRegisterFailed"));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4">
      {lockedCredential ? (
        <div className="grid gap-1">
          <Label className="text-muted-foreground text-xs">{t("credentialLabel")}</Label>
          <div className="border-border bg-muted/30 rounded-md border px-2.5 py-1.5 text-sm">
            {lockedCredential.label}{" "}
            <span className="text-muted-foreground">· {lockedCredential.kind}</span>
          </div>
        </div>
      ) : (
        <div className="grid gap-2">
          <Label htmlFor="cm-cred">{t("credentialLabel")}</Label>
          <Select
            value={providerCredentialId || undefined}
            onValueChange={(v) => v && setProviderCredentialId(v)}
          >
            <SelectTrigger id="cm-cred" className="w-full">
              <SelectValue placeholder={t("credentialPlaceholder")}>
                {(value) => {
                  const c = credentials.find((x) => x.id === value);
                  return c ? `${c.label} (${c.kind})` : t("credentialPlaceholder");
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {credentials.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.label} ({c.kind})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      <div className="grid gap-2">
        <Label htmlFor="cm-name">{t("displayNameLabel")}</Label>
        <Input
          id="cm-name"
          required
          placeholder={t("displayNamePlaceholder")}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <p className="text-muted-foreground text-[11px]">{t("displayNameHelp")}</p>
      </div>

      <div className="grid gap-2">
        <Label htmlFor="cm-model">{t("wireModelLabel")}</Label>
        <Input
          id="cm-model"
          required
          placeholder={t("wireModelPlaceholder")}
          value={modelName}
          onChange={(e) => setModelName(e.target.value)}
        />
        <p className="text-muted-foreground text-[11px]">
          {t.rich("wireModelHelp", {
            code: (chunks) => <code className="font-mono">{chunks}</code>,
          })}
        </p>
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
        <p className="text-muted-foreground text-[11px]">{t("pricingHelp")}</p>
      </div>

      <div className="border-subtle mt-2 flex justify-end gap-2 border-t pt-5">
        <Button type="button" variant="ghost" onClick={onCancel}>
          {tCommon("cancel")}
        </Button>
        <Button type="submit" disabled={submitting || !name || !modelName || !providerCredentialId}>
          {submitting ? t("registering") : t("registerButton")}
        </Button>
      </div>
    </form>
  );
}

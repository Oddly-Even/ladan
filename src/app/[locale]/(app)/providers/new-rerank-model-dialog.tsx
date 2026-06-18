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
import { createRerankModelAction } from "@/app/actions/providers";
import { PRICING_CURRENCIES } from "@/lib/schemas/embedding-model";

/**
 * Form body for registering a new rerank model. Reranking calls the
 * provider's Cohere-style `{baseUrl}/rerank`, so only `openai-compatible`
 * credentials (which carry a baseUrl) qualify — the credential list is
 * filtered to those.
 */
export function NewRerankModelForm({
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
  const t = useTranslations("Providers.rerank");
  const tCommon = useTranslations("Common");
  const router = useRouter();

  const eligible = credentials.filter((c) => c.kind === "openai-compatible");
  const lockedCredential =
    defaultCredentialId && eligible.find((c) => c.id === defaultCredentialId)
      ? eligible.find((c) => c.id === defaultCredentialId)!
      : null;
  const defaultIsIneligible = !!defaultCredentialId && !lockedCredential;

  const [name, setName] = useState("");
  const [providerCredentialId, setProviderCredentialId] = useState(
    lockedCredential ? lockedCredential.id : "",
  );
  const [modelName, setModelName] = useState("");
  // Most rerankers (the bge-reranker family) cap input at 512 tokens; prefill
  // that safe default so new models truncate documents to fit out of the box.
  const [maxInputTokens, setMaxInputTokens] = useState<string>("512");
  const [pricingCurrency, setPricingCurrency] = useState<string>("SEK");
  const [price, setPrice] = useState<string>("");
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const nextPrice = price.trim() || null;
      const trimmedMaxTokens = maxInputTokens.trim();
      await createRerankModelAction({
        name,
        providerCredentialId,
        modelName,
        maxInputTokens: trimmedMaxTokens ? Number(trimmedMaxTokens) : null,
        pricingCurrency: nextPrice ? pricingCurrency : null,
        inputPricePerMillion: nextPrice,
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

  if (eligible.length === 0 || defaultIsIneligible) {
    return (
      <div className="grid gap-4">
        <p className="text-muted-foreground text-[13px]">{t("noEligibleCredential")}</p>
        <div className="flex justify-end">
          <Button type="button" variant="ghost" onClick={onCancel}>
            {tCommon("cancel")}
          </Button>
        </div>
      </div>
    );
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
          <Label htmlFor="rm-cred">{t("credentialLabel")}</Label>
          <Select
            value={providerCredentialId || undefined}
            onValueChange={(v) => v && setProviderCredentialId(v)}
          >
            <SelectTrigger id="rm-cred" className="w-full">
              <SelectValue placeholder={t("credentialPlaceholder")}>
                {(value) => {
                  const c = eligible.find((x) => x.id === value);
                  return c ? `${c.label} (${c.kind})` : t("credentialPlaceholder");
                }}
              </SelectValue>
            </SelectTrigger>
            <SelectContent>
              {eligible.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.label} ({c.kind})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      <div className="grid gap-2">
        <Label htmlFor="rm-name">{t("displayNameLabel")}</Label>
        <Input
          id="rm-name"
          required
          placeholder={t("displayNamePlaceholder")}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>

      <div className="grid gap-2">
        <Label htmlFor="rm-model">{t("wireModelLabel")}</Label>
        <Input
          id="rm-model"
          required
          placeholder={t("wireModelPlaceholder")}
          value={modelName}
          onChange={(e) => setModelName(e.target.value)}
        />
      </div>

      <div className="grid gap-2">
        <Label htmlFor="rm-max-tokens">{t("maxTokensLabel")}</Label>
        <Input
          id="rm-max-tokens"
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

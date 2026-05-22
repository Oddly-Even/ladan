"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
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
      toast.success("Chat model registered");
      router.refresh();
      onSuccess();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to register model");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="grid gap-4">
      {lockedCredential ? (
        <div className="grid gap-1">
          <Label className="text-muted-foreground text-xs">Credential</Label>
          <div className="border-border bg-muted/30 rounded-md border px-2.5 py-1.5 text-sm">
            {lockedCredential.label}{" "}
            <span className="text-muted-foreground">· {lockedCredential.kind}</span>
          </div>
        </div>
      ) : (
        <div className="grid gap-2">
          <Label htmlFor="cm-cred">Credential</Label>
          <select
            id="cm-cred"
            required
            value={providerCredentialId}
            onChange={(e) => setProviderCredentialId(e.target.value)}
            className="border-border bg-background h-9 rounded-md border px-3 text-sm"
          >
            <option value="">Select…</option>
            {credentials.map((c) => (
              <option key={c.id} value={c.id}>
                {c.label} ({c.kind})
              </option>
            ))}
          </select>
        </div>
      )}

      <div className="grid gap-2">
        <Label htmlFor="cm-name">Display name</Label>
        <Input
          id="cm-name"
          required
          placeholder="GPT-4o mini (default)"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <p className="text-muted-foreground text-[11px]">
          Operator-facing label. Shown in the template parameter dropdown.
        </p>
      </div>

      <div className="grid gap-2">
        <Label htmlFor="cm-model">Wire model id</Label>
        <Input
          id="cm-model"
          required
          placeholder="gpt-4o-mini"
          value={modelName}
          onChange={(e) => setModelName(e.target.value)}
        />
        <p className="text-muted-foreground text-[11px]">
          The exact model name the provider expects, e.g.{" "}
          <code className="font-mono">gpt-4o-mini</code>,{" "}
          <code className="font-mono">claude-3-5-sonnet-latest</code>, or any openai-compatible
          model id.
        </p>
      </div>

      <div className="grid gap-2">
        <Label>Pricing (per 1M tokens)</Label>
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
            placeholder="Input price"
            aria-label="Input price per 1M tokens"
            value={inputPrice}
            onChange={(e) => setInputPrice(e.target.value)}
          />
          <Input
            type="text"
            inputMode="decimal"
            placeholder="Output price"
            aria-label="Output price per 1M tokens"
            value={outputPrice}
            onChange={(e) => setOutputPrice(e.target.value)}
          />
        </div>
        <Input
          type="text"
          inputMode="decimal"
          placeholder="Cached-input price (optional, OpenAI prompt caching)"
          aria-label="Cached-input price per 1M tokens"
          value={cachedInputPrice}
          onChange={(e) => setCachedInputPrice(e.target.value)}
        />
        <p className="text-muted-foreground text-[11px]">
          Input + output are filled together (or both left blank); cached-input is optional.
        </p>
      </div>

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={submitting || !name || !modelName || !providerCredentialId}>
          {submitting ? "Registering…" : "Register"}
        </Button>
      </div>
    </form>
  );
}

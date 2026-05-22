"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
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
import { createEmbeddingModelAction } from "@/app/actions/providers";
import { PRICING_CURRENCIES } from "@/lib/schemas/embedding-model";
import { CUSTOM_PREFIX_ID, PREFIX_PRESETS } from "./embedding-prefix-presets";

/**
 * Form body for registering a new embedding model.
 *
 * Owns its own state but not the surrounding Dialog/Button — the parent
 * (NewModelDialog) handles open/close + the trigger. `onSuccess` fires
 * after a successful create so the parent can close the dialog.
 */
export function NewEmbeddingModelForm({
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
  const [dim, setDim] = useState(1536);
  const [chunkSize, setChunkSize] = useState(512);
  const [chunkOverlap, setChunkOverlap] = useState(64);
  const [prefixPreset, setPrefixPreset] = useState("none");
  const [passagePrefix, setPassagePrefix] = useState("");
  const [queryPrefix, setQueryPrefix] = useState("");
  const [pricingCurrency, setPricingCurrency] = useState<string>("USD");
  const [inputPrice, setInputPrice] = useState<string>("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  function applyPrefixPreset(id: string) {
    setPrefixPreset(id);
    if (id === CUSTOM_PREFIX_ID) return; // leave the text inputs as-is for the operator
    const preset = PREFIX_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setPassagePrefix(preset.passagePrefix);
    setQueryPrefix(preset.queryPrefix);
  }

  const lockedCredential = defaultCredentialId
    ? credentials.find((c) => c.id === defaultCredentialId)
    : null;

  /**
   * Light heuristic: when the operator types a known model family in
   * `modelName`, switch the prefix preset to the matching one. Only acts
   * when the operator is still on the default "none" preset so a manual
   * pick isn't clobbered.
   */
  function suggestPrefixes(name: string) {
    if (prefixPreset !== "none") return;
    const lower = name.toLowerCase();
    // Order matters: match the most specific substrings first so an
    // -instruct variant doesn't get matched by the plain "e5" rule below.
    if (lower.includes("qwen3-embedding")) applyPrefixPreset("qwen3-instruct");
    else if (lower.includes("instruct") && lower.includes("e5")) applyPrefixPreset("e5-instruct");
    else if (lower.includes("e5")) applyPrefixPreset("e5");
    else if (lower.includes("nomic-embed-text")) applyPrefixPreset("nomic");
    else if (lower.includes("arctic-embed")) applyPrefixPreset("arctic");
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      // Pricing is all-or-nothing on create just like on edit: empty
      // input price → null + null; filled → both currency + price.
      const trimmedPrice = inputPrice.trim() || null;
      await createEmbeddingModelAction({
        name,
        providerCredentialId,
        modelName,
        dim,
        chunkSize,
        chunkOverlap,
        passagePrefix,
        queryPrefix,
        pricingCurrency: trimmedPrice ? pricingCurrency : null,
        inputPricePerMillion: trimmedPrice,
      });
      toast.success("Embedding model registered");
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
          <Label htmlFor="credential">Credential</Label>
          <Select
            value={providerCredentialId}
            onValueChange={(v) => v && setProviderCredentialId(v)}
            required
          >
            <SelectTrigger id="credential">
              <SelectValue placeholder="Choose a credential" />
            </SelectTrigger>
            <SelectContent>
              {credentials.map((c) => (
                <SelectItem key={c.id} value={c.id}>
                  {c.label} <span className="text-muted-foreground">· {c.kind}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      <div className="grid gap-2">
        <Label htmlFor="name">Display name</Label>
        <Input
          id="name"
          required
          placeholder="OpenAI text-embedding-3-small"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="modelName">Wire-level model id</Label>
        <Input
          id="modelName"
          required
          placeholder="text-embedding-3-small"
          value={modelName}
          onChange={(e) => {
            setModelName(e.target.value);
            suggestPrefixes(e.target.value);
          }}
        />
      </div>
      <div className="grid gap-2">
        <Label htmlFor="dim">Vector dimension</Label>
        <Input
          id="dim"
          type="number"
          min={1}
          max={4096}
          required
          value={dim}
          onChange={(e) => setDim(Number.parseInt(e.target.value, 10))}
        />
      </div>

      <div className="grid gap-2">
        <Label>Pricing (per 1M input tokens)</Label>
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
            placeholder="e.g. 0.02 (leave blank for no price)"
            value={inputPrice}
            onChange={(e) => setInputPrice(e.target.value)}
          />
        </div>
        <p className="text-muted-foreground text-xs">
          Swedish providers (AI Sweden, Spaces, Telia) bill in SEK; OpenAI / Anthropic in USD. Pick
          the currency your provider invoices you in — ladan does not convert between currencies.
        </p>
      </div>

      <button
        type="button"
        onClick={() => setShowAdvanced(!showAdvanced)}
        className="text-muted-foreground hover:text-foreground text-left text-xs underline"
      >
        {showAdvanced ? "− Hide" : "+ Show"} advanced (chunking + prefixes)
      </button>

      {showAdvanced ? (
        <div className="grid gap-4 rounded-md border border-dashed p-3">
          <div className="grid grid-cols-2 gap-2">
            <div className="grid gap-2">
              <Label htmlFor="chunkSize">Chunk size (tokens)</Label>
              <Input
                id="chunkSize"
                type="number"
                min={64}
                max={8000}
                value={chunkSize}
                onChange={(e) => setChunkSize(Number.parseInt(e.target.value, 10))}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="chunkOverlap">Overlap (tokens)</Label>
              <Input
                id="chunkOverlap"
                type="number"
                min={0}
                max={2000}
                value={chunkOverlap}
                onChange={(e) => setChunkOverlap(Number.parseInt(e.target.value, 10))}
              />
            </div>
          </div>
          <p className="text-muted-foreground text-xs">
            Tokens (cl100k_base). 512/64 is a safe default. Bump for richer retrieval on models with
            ≥2k token context; reduce only if the model has a strict 512 cap.
          </p>

          <div className="grid gap-2">
            <Label htmlFor="prefixPreset">Prefix preset</Label>
            <Select value={prefixPreset} onValueChange={(v) => v && applyPrefixPreset(v)}>
              <SelectTrigger id="prefixPreset" className="w-full">
                <SelectValue placeholder="None" />
              </SelectTrigger>
              <SelectContent>
                {PREFIX_PRESETS.map((p) => (
                  <SelectItem key={p.id} value={p.id}>
                    {p.label}
                  </SelectItem>
                ))}
                <SelectItem value={CUSTOM_PREFIX_ID}>Custom</SelectItem>
              </SelectContent>
            </Select>
            {prefixPreset === CUSTOM_PREFIX_ID ? (
              <p className="text-muted-foreground text-xs">
                Free-text prefixes for niche models. Leave either blank to skip that side.
              </p>
            ) : (
              <p className="text-muted-foreground text-xs">
                {PREFIX_PRESETS.find((p) => p.id === prefixPreset)?.description}
              </p>
            )}
          </div>

          {prefixPreset === CUSTOM_PREFIX_ID ? (
            <>
              <div className="grid gap-2">
                <Label htmlFor="passagePrefix">Passage prefix</Label>
                <Textarea
                  id="passagePrefix"
                  rows={2}
                  placeholder="e.g. passage: "
                  value={passagePrefix}
                  onChange={(e) => setPassagePrefix(e.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="queryPrefix">Query prefix</Label>
                <Textarea
                  id="queryPrefix"
                  rows={2}
                  placeholder="e.g. query: "
                  value={queryPrefix}
                  onChange={(e) => setQueryPrefix(e.target.value)}
                />
                <p className="text-muted-foreground text-xs">
                  Use a real line break for instruct-style templates.
                </p>
              </div>
            </>
          ) : null}
        </div>
      ) : null}

      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
        <Button type="submit" disabled={submitting || !providerCredentialId || !name || !modelName}>
          {submitting ? "Adding…" : "Add"}
        </Button>
      </div>
    </form>
  );
}

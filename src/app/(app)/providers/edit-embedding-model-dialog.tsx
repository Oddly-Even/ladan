"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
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
import { Textarea } from "@/components/ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { updateEmbeddingModelAction } from "@/app/actions/providers";
import { PRICING_CURRENCIES } from "@/lib/schemas/embedding-model";
import { CUSTOM_PREFIX_ID, PREFIX_PRESETS, matchPrefixPreset } from "./embedding-prefix-presets";
import { formatPriceForInput } from "./format-price";

export type EditableEmbeddingModel = {
  id: string;
  name: string;
  modelName: string;
  dim: number;
  chunkSize: number;
  chunkOverlap: number;
  passagePrefix: string;
  queryPrefix: string;
  pricingCurrency: string | null;
  inputPricePerMillion: string | null;
};

export function EditEmbeddingModelDialog(props: {
  model: EditableEmbeddingModel;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { model, open, onOpenChange } = props;
  // Mount the form only while open + key on model.id so reopening / switching
  // model gives a fresh state slate seeded from current props.
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {open ? <EditEmbeddingModelForm key={model.id} {...props} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function EditEmbeddingModelForm({
  model,
  onOpenChange,
}: {
  model: EditableEmbeddingModel;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const [name, setName] = useState(model.name);
  const [chunkSize, setChunkSize] = useState(model.chunkSize);
  const [chunkOverlap, setChunkOverlap] = useState(model.chunkOverlap);
  const [prefixPreset, setPrefixPreset] = useState(() =>
    matchPrefixPreset(model.passagePrefix, model.queryPrefix),
  );
  const [passagePrefix, setPassagePrefix] = useState(model.passagePrefix);
  const [queryPrefix, setQueryPrefix] = useState(model.queryPrefix);
  // Pricing block — empty string in the input means "no price set" and
  // translates to null when patching. The currency dropdown defaults to
  // USD only so an operator who fills in a price has a sensible starting
  // currency; if they leave the price blank we send null + null.
  const [pricingCurrency, setPricingCurrency] = useState<string>(model.pricingCurrency ?? "USD");
  const [inputPrice, setInputPrice] = useState<string>(
    formatPriceForInput(model.inputPricePerMillion),
  );
  const [submitting, setSubmitting] = useState(false);

  function applyPrefixPreset(id: string) {
    setPrefixPreset(id);
    if (id === CUSTOM_PREFIX_ID) return;
    const preset = PREFIX_PRESETS.find((p) => p.id === id);
    if (!preset) return;
    setPassagePrefix(preset.passagePrefix);
    setQueryPrefix(preset.queryPrefix);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const patch: Record<string, unknown> = {};
      if (name !== model.name) patch.name = name;
      if (chunkSize !== model.chunkSize) patch.chunkSize = chunkSize;
      if (chunkOverlap !== model.chunkOverlap) patch.chunkOverlap = chunkOverlap;
      if (passagePrefix !== model.passagePrefix) patch.passagePrefix = passagePrefix;
      if (queryPrefix !== model.queryPrefix) patch.queryPrefix = queryPrefix;
      // Pricing: empty input → null + null (both fields together). Filled →
      // currency + decimal string. We only include the keys when they
      // changed so unrelated patches stay narrow. The stored value is
      // padded to 8 fractional digits; normalize before comparing so a
      // no-op open + save doesn't generate a spurious patch.
      const nextPrice = inputPrice.trim() || null;
      const nextCurrency = nextPrice ? pricingCurrency : null;
      const trimmedStored = formatPriceForInput(model.inputPricePerMillion) || null;
      if (nextPrice !== trimmedStored) patch.inputPricePerMillion = nextPrice;
      if (nextCurrency !== model.pricingCurrency) patch.pricingCurrency = nextCurrency;
      if (Object.keys(patch).length === 0) {
        toast.info("Nothing changed");
        onOpenChange(false);
        return;
      }
      await updateEmbeddingModelAction(model.id, patch);
      toast.success("Model updated");
      router.refresh();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update model");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Edit embedding model</DialogTitle>
        <DialogDescription>
          The wire-level model id (<code className="font-mono">{model.modelName}</code>), the
          dimension ({model.dim}), and the credential link are immutable — changing them would
          orphan existing embeddings. To change them, register a new model and re-crawl. Edits here
          only affect future ingestion + queries.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={onSubmit} className="grid gap-4">
        <div className="grid gap-2">
          <Label htmlFor="edit-name">Display name</Label>
          <Input id="edit-name" required value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="grid grid-cols-2 gap-2">
          <div className="grid gap-2">
            <Label htmlFor="edit-chunkSize">Chunk size (tokens)</Label>
            <Input
              id="edit-chunkSize"
              type="number"
              min={64}
              max={8000}
              value={chunkSize}
              onChange={(e) => setChunkSize(Number.parseInt(e.target.value, 10))}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="edit-chunkOverlap">Overlap (tokens)</Label>
            <Input
              id="edit-chunkOverlap"
              type="number"
              min={0}
              max={2000}
              value={chunkOverlap}
              onChange={(e) => setChunkOverlap(Number.parseInt(e.target.value, 10))}
            />
          </div>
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
            Swedish providers (AI Sweden, Spaces, Telia) bill in SEK; OpenAI / Anthropic in USD.
            Pick the currency your provider invoices you in — eneo does not convert between
            currencies. Leave the price blank to record tokens without cost.
          </p>
        </div>
        <div className="grid gap-2">
          <Label htmlFor="edit-prefixPreset">Prefix preset</Label>
          <Select value={prefixPreset} onValueChange={(v) => v && applyPrefixPreset(v)}>
            <SelectTrigger id="edit-prefixPreset" className="w-full">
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
              <Label htmlFor="edit-passagePrefix">Passage prefix</Label>
              <Textarea
                id="edit-passagePrefix"
                rows={2}
                placeholder="e.g. passage: "
                value={passagePrefix}
                onChange={(e) => setPassagePrefix(e.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="edit-queryPrefix">Query prefix</Label>
              <Textarea
                id="edit-queryPrefix"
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

        <p className="text-muted-foreground text-xs">
          Existing chunks + embeddings keep the chunk-size / overlap they were created with until
          the source is re-crawled. Prefix changes apply on the next query and next ingest.
        </p>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting || !name}>
            {submitting ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

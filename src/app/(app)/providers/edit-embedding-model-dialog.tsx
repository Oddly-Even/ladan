"use client";

import { useEffect, useState } from "react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { updateEmbeddingModelAction } from "@/app/actions/providers";
import {
  CUSTOM_PREFIX_ID,
  PREFIX_PRESETS,
  matchPrefixPreset,
} from "./embedding-prefix-presets";

export type EditableEmbeddingModel = {
  id: string;
  name: string;
  modelName: string;
  dim: number;
  chunkSize: number;
  chunkOverlap: number;
  passagePrefix: string;
  queryPrefix: string;
};

export function EditEmbeddingModelDialog({
  model,
  open,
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
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (open) {
      setName(model.name);
      setChunkSize(model.chunkSize);
      setChunkOverlap(model.chunkOverlap);
      setPrefixPreset(matchPrefixPreset(model.passagePrefix, model.queryPrefix));
      setPassagePrefix(model.passagePrefix);
      setQueryPrefix(model.queryPrefix);
    }
  }, [open, model]);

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
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Edit embedding model</DialogTitle>
          <DialogDescription>
            The wire-level model id (<code className="font-mono">{model.modelName}</code>), the
            dimension ({model.dim}), and the credential link are immutable — changing them would
            orphan existing embeddings. To change them, register a new model and re-crawl.
            Edits here only affect future ingestion + queries.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid gap-4">
          <div className="grid gap-2">
            <Label htmlFor="edit-name">Display name</Label>
            <Input
              id="edit-name"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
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
            <Label htmlFor="edit-prefixPreset">Prefix preset</Label>
            <Select
              value={prefixPreset}
              onValueChange={(v) => v && applyPrefixPreset(v)}
            >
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
                <Input
                  id="edit-passagePrefix"
                  placeholder="e.g. passage: "
                  value={passagePrefix}
                  onChange={(e) => setPassagePrefix(e.target.value)}
                />
              </div>
              <div className="grid gap-2">
                <Label htmlFor="edit-queryPrefix">Query prefix</Label>
                <Input
                  id="edit-queryPrefix"
                  placeholder="e.g. query: "
                  value={queryPrefix}
                  onChange={(e) => setQueryPrefix(e.target.value)}
                />
              </div>
            </>
          ) : null}

          <p className="text-muted-foreground text-xs">
            Existing chunks + embeddings keep the chunk-size / overlap they were created with
            until the source is re-crawled. Prefix changes apply on the next query and next
            ingest.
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
      </DialogContent>
    </Dialog>
  );
}

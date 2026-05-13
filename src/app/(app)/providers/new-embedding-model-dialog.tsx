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
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { createEmbeddingModelAction } from "@/app/actions/providers";

export function NewEmbeddingModelDialog({
  credentials,
}: {
  credentials: { id: string; label: string; kind: string }[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [providerCredentialId, setProviderCredentialId] = useState("");
  const [modelName, setModelName] = useState("");
  const [dim, setDim] = useState(1536);
  const [chunkSize, setChunkSize] = useState(512);
  const [chunkOverlap, setChunkOverlap] = useState(64);
  const [passagePrefix, setPassagePrefix] = useState("");
  const [queryPrefix, setQueryPrefix] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setName("");
      setProviderCredentialId("");
      setModelName("");
      setDim(1536);
      setChunkSize(512);
      setChunkOverlap(64);
      setPassagePrefix("");
      setQueryPrefix("");
      setShowAdvanced(false);
    }, 200);
  }

  /**
   * Light heuristic: when the operator types a known model family in
   * `modelName`, suggest the right prefixes. Doesn't auto-apply — only
   * pre-fills if the operator hasn't touched the prefix fields yet.
   */
  function suggestPrefixes(name: string) {
    const lower = name.toLowerCase();
    if (passagePrefix || queryPrefix) return; // operator already customized
    if (lower.includes("e5")) {
      setPassagePrefix("passage: ");
      setQueryPrefix("query: ");
    } else if (lower.includes("nomic-embed-text")) {
      setPassagePrefix("search_document: ");
      setQueryPrefix("search_query: ");
    } else if (lower.includes("arctic-embed")) {
      setQueryPrefix("Represent this sentence for searching relevant passages: ");
    }
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await createEmbeddingModelAction({
        name,
        providerCredentialId,
        modelName,
        dim,
        chunkSize,
        chunkOverlap,
        passagePrefix,
        queryPrefix,
      });
      toast.success("Embedding model registered");
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to register model");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)} disabled={credentials.length === 0}>
        + Add model
      </Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add embedding model</DialogTitle>
            <DialogDescription>
              Registering creates the matching <code>chunk_embedding_{`{dim}`}</code> table on
              first use. The dimension must match the upstream model.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onSubmit} className="grid gap-4">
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
                  Tokens (cl100k_base). 512/64 is a safe default. Bump for richer retrieval on
                  models with ≥2k token context; reduce only if the model has a strict 512 cap.
                </p>

                <div className="grid gap-2">
                  <Label htmlFor="passagePrefix">Passage prefix</Label>
                  <Input
                    id="passagePrefix"
                    placeholder="e.g. passage: (e5), search_document: (nomic)"
                    value={passagePrefix}
                    onChange={(e) => setPassagePrefix(e.target.value)}
                  />
                </div>
                <div className="grid gap-2">
                  <Label htmlFor="queryPrefix">Query prefix</Label>
                  <Input
                    id="queryPrefix"
                    placeholder="e.g. query: (e5), search_query: (nomic)"
                    value={queryPrefix}
                    onChange={(e) => setQueryPrefix(e.target.value)}
                  />
                </div>
                <p className="text-muted-foreground text-xs">
                  Some embedding models (e5, nomic-embed-text, Snowflake Arctic) require
                  prefixes on documents and/or queries. Without them, retrieval quality silently
                  collapses. Leave empty for OpenAI and most BGE models. Check your model's card.
                </p>
              </div>
            ) : null}

            <DialogFooter>
              <Button type="button" variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button
                type="submit"
                disabled={submitting || !providerCredentialId || !name || !modelName}
              >
                {submitting ? "Adding…" : "Add"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

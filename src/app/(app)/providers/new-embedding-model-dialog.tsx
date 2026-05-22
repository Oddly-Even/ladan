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
import { createEmbeddingModelAction } from "@/app/actions/providers";
import { CUSTOM_PREFIX_ID, PREFIX_PRESETS } from "./embedding-prefix-presets";

export function NewEmbeddingModelDialog({
  credentials,
  defaultCredentialId,
  triggerSize = "default",
}: {
  credentials: { id: string; label: string; kind: string }[];
  /**
   * Pre-locks the model to one credential — used when the dialog is opened
   * from a per-provider section in the UI. The Credential picker is hidden
   * in that case; the operator added a model "to this provider" by intent.
   */
  defaultCredentialId?: string;
  triggerSize?: "default" | "sm";
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [providerCredentialId, setProviderCredentialId] = useState(defaultCredentialId ?? "");
  const [modelName, setModelName] = useState("");
  const [dim, setDim] = useState(1536);
  const [chunkSize, setChunkSize] = useState(512);
  const [chunkOverlap, setChunkOverlap] = useState(64);
  const [prefixPreset, setPrefixPreset] = useState("none");
  const [passagePrefix, setPassagePrefix] = useState("");
  const [queryPrefix, setQueryPrefix] = useState("");
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setName("");
      setProviderCredentialId(defaultCredentialId ?? "");
      setModelName("");
      setDim(1536);
      setChunkSize(512);
      setChunkOverlap(64);
      setPrefixPreset("none");
      setPassagePrefix("");
      setQueryPrefix("");
      setShowAdvanced(false);
    }, 200);
  }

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
      <Button
        size={triggerSize === "sm" ? "sm" : "default"}
        variant={triggerSize === "sm" ? "outline" : "default"}
        onClick={() => setOpen(true)}
        disabled={credentials.length === 0}
      >
        + Add model
      </Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Add embedding model</DialogTitle>
            <DialogDescription>
              Registering creates the matching <code>chunk_embedding_{`{dim}`}</code> table on first
              use. The dimension must match the upstream model.
            </DialogDescription>
          </DialogHeader>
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

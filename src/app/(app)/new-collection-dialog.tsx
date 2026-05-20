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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createCollectionAction } from "@/app/actions/collections";

type EmbeddingModelOption = {
  id: string;
  name: string;
  modelName: string;
  dim: number;
};

export function NewCollectionDialog({
  availableModels,
  defaultEmbeddingModelId,
}: {
  availableModels: EmbeddingModelOption[];
  /**
   * Pre-selects this model in the dropdown. Pass the id of the row flagged
   * `is_default = true` so operators don't have to pick every time. The
   * server-side fallback would still kick in if this is absent, but
   * pre-filling the UI keeps the chosen model visible before submit.
   */
  defaultEmbeddingModelId?: string;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [modelId, setModelId] = useState(defaultEmbeddingModelId ?? "");
  const [submitting, setSubmitting] = useState(false);

  function close() {
    setOpen(false);
    setTimeout(() => {
      setSlug("");
      setName("");
      setModelId(defaultEmbeddingModelId ?? "");
    }, 200);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await createCollectionAction({ slug, name, embeddingModelId: modelId });
      toast.success(
        "Collection created. To expose it via MCP, attach a search_knowledge tool to an MCP server.",
      );
      router.refresh();
      close();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create collection");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <Button onClick={() => setOpen(true)} disabled={availableModels.length === 0}>
        + New collection
      </Button>
      <Dialog open={open} onOpenChange={(o) => (o ? setOpen(o) : close())}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>New collection</DialogTitle>
            <DialogDescription>
              The slug is the Collection&apos;s stable identifier. MCP exposure happens separately
              under <strong>MCP servers</strong>.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={onSubmit} className="grid gap-4">
            <div className="grid gap-2">
              <Label htmlFor="slug">Slug</Label>
              <Input
                id="slug"
                required
                pattern="^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$"
                placeholder="sundsvall-public"
                value={slug}
                onChange={(e) => setSlug(e.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="name">Name</Label>
              <Input
                id="name"
                required
                placeholder="Sundsvall public web"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>
            <div className="grid gap-2">
              <Label htmlFor="model">Embedding model</Label>
              <Select value={modelId} onValueChange={(v) => v && setModelId(v)} required>
                <SelectTrigger id="model">
                  <SelectValue placeholder="Choose a model" />
                </SelectTrigger>
                <SelectContent>
                  {availableModels.map((m) => (
                    <SelectItem key={m.id} value={m.id}>
                      {m.name}{" "}
                      <span className="text-muted-foreground">
                        · {m.modelName} · dim {m.dim}
                      </span>
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <DialogFooter>
              <Button type="button" variant="ghost" onClick={close}>
                Cancel
              </Button>
              <Button type="submit" disabled={submitting || !slug || !name || !modelId}>
                {submitting ? "Creating…" : "Create"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </>
  );
}

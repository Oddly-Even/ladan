"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { Check } from "lucide-react";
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
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import {
  createSearchToolAction,
  updateSearchToolAction,
} from "@/app/actions/attach-collection";

export type CollectionPickerRow = {
  id: string;
  slug: string;
  name: string;
  embeddingModelId: string;
  modelName: string;
  dim: number;
};

export type SearchToolDialogMode =
  | { kind: "create" }
  | {
      kind: "edit";
      toolId: string;
      currentToolName: string;
      currentCollectionIds: string[];
      currentDescription: string;
    };

/**
 * Dialog for creating or editing a `search_knowledge` tool. The Collection
 * list is a checkable list; once the operator picks one, incompatible
 * collections (different embedding model) gray out — a hint that the
 * single-kNN-query invariant is real and not optional.
 *
 * In create mode the tool name is auto-derived server-side; advanced
 * operators can override via the optional "wire name" field.
 *
 * In edit mode the tool name is shown read-only — MCP clients cache tool
 * descriptors by name, so renaming has to be a remove-and-re-add.
 */
export function SearchToolDialog({
  open,
  onOpenChange,
  mode,
  serverSlug,
  collections,
  triggerLabel = "+ Add tool",
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  mode: SearchToolDialogMode;
  serverSlug: string;
  collections: CollectionPickerRow[];
  triggerLabel?: string;
}) {
  const router = useRouter();
  const isEdit = mode.kind === "edit";

  const [selected, setSelected] = useState<Set<string>>(() =>
    mode.kind === "edit" ? new Set(mode.currentCollectionIds) : new Set(),
  );
  const [toolName, setToolName] = useState("");
  const [description, setDescription] = useState(
    mode.kind === "edit" ? mode.currentDescription : "",
  );
  const [submitting, setSubmitting] = useState(false);

  // Reset state when the dialog (re)opens — important for the edit flow
  // when the operator opens the dialog for different tools in sequence.
  useEffect(() => {
    if (!open) return;
    setSelected(mode.kind === "edit" ? new Set(mode.currentCollectionIds) : new Set());
    setToolName("");
    setDescription(mode.kind === "edit" ? mode.currentDescription : "");
  }, [open, mode]);

  // Derive the "pinned" embedding model from the current selection. Once
  // the operator picks one Collection, only Collections with the matching
  // embedding_model_id can be added — the rest are visually disabled.
  const pinnedModelId = useMemo<string | null>(() => {
    if (selected.size === 0) return null;
    const first = collections.find((c) => selected.has(c.id));
    return first?.embeddingModelId ?? null;
  }, [selected, collections]);

  function toggle(id: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const collectionIds = [...selected];
      if (collectionIds.length === 0) {
        toast.error("Select at least one Collection");
        setSubmitting(false);
        return;
      }
      if (mode.kind === "edit") {
        await updateSearchToolAction(serverSlug, {
          toolId: mode.toolId,
          collectionIds,
          description,
        });
        toast.success("Tool updated");
      } else {
        await createSearchToolAction(serverSlug, {
          collectionIds,
          toolName: toolName.trim() || undefined,
          description,
        });
        toast.success("Tool created");
      }
      router.refresh();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to save tool");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? (
              <>
                Edit tool{" "}
                <code className="font-mono text-sm">
                  {mode.kind === "edit" ? mode.currentToolName : ""}
                </code>
              </>
            ) : (
              "Add search tool"
            )}
          </DialogTitle>
          <DialogDescription>
            Pick the Collections this tool searches across. All Collections in one tool must
            share an embedding model — incompatible options are disabled below.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="grid gap-4">
          <div className="grid gap-2">
            <div className="flex items-baseline justify-between">
              <Label>Collections</Label>
              {pinnedModelId ? (
                <span className="text-[11px] text-muted-foreground">
                  Pinned to:{" "}
                  <span className="font-mono">
                    {collections.find((c) => c.id === pinnedModelId)?.modelName ?? ""}
                  </span>
                </span>
              ) : null}
            </div>
            <div className="grid max-h-60 gap-1 overflow-y-auto rounded-md border border-border p-1">
              {collections.length === 0 ? (
                <div className="py-6 text-center text-xs text-muted-foreground">
                  No Collections exist yet. Create one first under{" "}
                  <span className="font-mono">/</span> (Collections).
                </div>
              ) : (
                collections.map((c) => {
                  const isChecked = selected.has(c.id);
                  const incompatible =
                    pinnedModelId !== null &&
                    c.embeddingModelId !== pinnedModelId &&
                    !isChecked;
                  return (
                    <label
                      key={c.id}
                      className={cn(
                        "flex items-start gap-2 rounded-md px-2 py-1.5 text-sm transition-colors",
                        incompatible
                          ? "cursor-not-allowed opacity-50"
                          : "cursor-pointer hover:bg-surface-2",
                      )}
                      title={
                        incompatible
                          ? "Different embedding model — create a separate tool to search this Collection"
                          : undefined
                      }
                    >
                      <CheckboxPrimitive.Root
                        checked={isChecked}
                        disabled={incompatible}
                        onCheckedChange={() => toggle(c.id)}
                        className={cn(
                          "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border border-border bg-background transition-colors",
                          "data-checked:border-brand data-checked:bg-brand",
                          "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-brand-ring",
                          incompatible && "pointer-events-none",
                        )}
                      >
                        <CheckboxPrimitive.Indicator className="text-brand-foreground">
                          <Check className="size-3" strokeWidth={3} />
                        </CheckboxPrimitive.Indicator>
                      </CheckboxPrimitive.Root>
                      <div className="min-w-0 grid gap-0.5">
                        <div className="flex items-center gap-2">
                          <span className="truncate font-medium">{c.name}</span>
                          <Badge variant="outline" className="font-mono text-[10px]">
                            {c.dim}d
                          </Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-x-2 font-mono text-[11px] text-muted-foreground">
                          <span>{c.slug}</span>
                          <span aria-hidden>·</span>
                          <span>{c.modelName}</span>
                        </div>
                      </div>
                    </label>
                  );
                })
              )}
            </div>
            <p className="text-[11px] text-muted-foreground">
              {selected.size} selected
            </p>
          </div>

          {!isEdit ? (
            <div className="grid gap-2">
              <Label htmlFor="toolName">
                Tool name <span className="text-muted-foreground">(optional)</span>
              </Label>
              <Input
                id="toolName"
                pattern="^[a-z0-9_]+$"
                placeholder="search_knowledge (auto)"
                value={toolName}
                onChange={(e) => setToolName(e.target.value)}
              />
              <p className="text-[11px] text-muted-foreground">
                Leave empty to auto-derive. Names are unique per server — duplicates auto-suffix
                with <code className="font-mono">_2</code>, <code className="font-mono">_3</code>, …
              </p>
            </div>
          ) : (
            <p className="text-[11px] text-muted-foreground">
              Wire-format name is immutable (MCP clients cache by name). To rename, remove and
              re-add.
            </p>
          )}

          <div className="grid gap-2">
            <Label htmlFor="description">
              Description for the LLM <span className="text-muted-foreground">(optional)</span>
            </Label>
            <Textarea
              id="description"
              rows={3}
              placeholder="e.g. Search the publicly indexed sundsvall.se content for events, opening hours, and visitor information."
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />
          </div>

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button type="submit" disabled={submitting || selected.size === 0}>
              {submitting
                ? isEdit
                  ? "Saving…"
                  : "Creating…"
                : isEdit
                  ? "Save"
                  : "Create tool"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Standalone trigger + dialog combo for the "+ Add tool" affordance on the
 * MCP server detail page. Edit is opened directly from the tools panel,
 * which manages its own open-state per row.
 */
export function AddSearchToolButton({
  serverSlug,
  collections,
  label = "+ Add tool",
}: {
  serverSlug: string;
  collections: CollectionPickerRow[];
  label?: string;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button onClick={() => setOpen(true)} disabled={collections.length === 0}>
        {label}
      </Button>
      <SearchToolDialog
        open={open}
        onOpenChange={setOpen}
        mode={{ kind: "create" }}
        serverSlug={serverSlug}
        collections={collections}
      />
    </>
  );
}

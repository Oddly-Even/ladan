"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Pencil, Star, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import {
  deleteEmbeddingModelAction,
  setEmbeddingModelDefaultAction,
} from "@/app/actions/providers";
import {
  EditEmbeddingModelDialog,
  type EditableEmbeddingModel,
} from "./edit-embedding-model-dialog";

export type EmbeddingModelUsageView = {
  collectionCount: number;
  uploadedFileCount: number;
  toolCount: number;
};

/**
 * One row in a provider's model table. Whole row is a click target that
 * opens the edit dialog. The mutable fields (display name, chunking,
 * prefixes) can be edited; the immutable identity (wire model id, dim) is
 * shown but not editable — see EmbeddingModelUpdateSchema for the rationale.
 *
 * The leading star toggles the deployment-wide default — filled when this
 * row is the default, empty otherwise. The trailing trash button removes
 * the model when nothing references it; in-use models keep the icon disabled
 * with a tooltip naming the consumers so the operator knows what to clean
 * up first.
 */
export function ModelRow({
  model,
  usage,
}: {
  model: EditableEmbeddingModel & { isDefault: boolean };
  usage: EmbeddingModelUsageView;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, startTransition] = useTransition();

  const inUseParts: string[] = [];
  if (usage.collectionCount > 0)
    inUseParts.push(`${usage.collectionCount} collection${usage.collectionCount === 1 ? "" : "s"}`);
  if (usage.uploadedFileCount > 0)
    inUseParts.push(
      `${usage.uploadedFileCount} uploaded file${usage.uploadedFileCount === 1 ? "" : "s"}`,
    );
  if (usage.toolCount > 0)
    inUseParts.push(`${usage.toolCount} MCP tool${usage.toolCount === 1 ? "" : "s"}`);
  const inUse = inUseParts.length > 0;
  const deleteDisabledTitle = inUse
    ? `In use by ${inUseParts.join(", ")} — remove or re-embed those before deleting.`
    : "Delete embedding model";

  function onToggleDefault(e: React.MouseEvent) {
    e.stopPropagation();
    if (busy || model.isDefault) return;
    setBusy(true);
    startTransition(async () => {
      try {
        await setEmbeddingModelDefaultAction(model.id);
        toast.success(`Default embedding model: ${model.name}`);
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to set default");
      } finally {
        setBusy(false);
      }
    });
  }

  function onDelete(e: React.MouseEvent) {
    e.stopPropagation();
    if (busy || inUse) return;
    if (!confirm(`Delete embedding model "${model.name}"? This cannot be undone.`)) return;
    setBusy(true);
    startTransition(async () => {
      try {
        await deleteEmbeddingModelAction(model.id);
        toast.success("Embedding model removed");
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : "Failed to delete");
      } finally {
        setBusy(false);
      }
    });
  }

  return (
    <>
      <TableRow
        onClick={() => setOpen(true)}
        className="group/row hover:bg-surface-2 cursor-pointer"
      >
        <TableCell className="px-4 font-medium tracking-[-0.005em]">
          <span className="inline-flex items-center gap-2">
            <button
              type="button"
              onClick={onToggleDefault}
              disabled={busy}
              title={
                model.isDefault
                  ? "Default for new collections"
                  : "Set as default for new collections"
              }
              aria-label={
                model.isDefault
                  ? `${model.name} is the default embedding model`
                  : `Set ${model.name} as the default embedding model`
              }
              aria-pressed={model.isDefault}
              className="text-muted-foreground hover:text-brand inline-flex cursor-pointer items-center transition-colors disabled:cursor-wait disabled:opacity-50"
            >
              <Star
                aria-hidden
                strokeWidth={1.75}
                className={model.isDefault ? "text-brand size-4 fill-current" : "size-4"}
              />
            </button>
            {model.name}
            {model.isDefault ? (
              <Badge variant="soft" className="text-[10px] tracking-wide uppercase">
                Default
              </Badge>
            ) : null}
            <Pencil
              aria-hidden
              strokeWidth={1.75}
              className="text-muted-foreground size-3 opacity-0 transition-opacity duration-150 group-hover/row:opacity-100"
            />
          </span>
        </TableCell>
        <TableCell className="text-muted-foreground font-mono text-[12px]">
          {model.modelName}
        </TableCell>
        <TableCell className="font-mono text-[12px]">{model.dim}</TableCell>
        <TableCell className="text-muted-foreground font-mono text-[12px]">
          {model.chunkSize} · {model.chunkOverlap}
        </TableCell>
        <TableCell>
          {model.passagePrefix || model.queryPrefix ? (
            <Badge variant="soft" className="font-mono">
              prefixed
            </Badge>
          ) : (
            <span className="text-muted-foreground text-[11px]">none</span>
          )}
        </TableCell>
        <TableCell className="pr-4 text-right">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label={deleteDisabledTitle}
            title={deleteDisabledTitle}
            onClick={onDelete}
            disabled={busy || inUse}
          >
            <Trash2 className="size-4" />
          </Button>
        </TableCell>
      </TableRow>
      <EditEmbeddingModelDialog model={model} open={open} onOpenChange={setOpen} />
    </>
  );
}

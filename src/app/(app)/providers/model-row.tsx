"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Pencil, Star } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { TableCell, TableRow } from "@/components/ui/table";
import { setEmbeddingModelDefaultAction } from "@/app/actions/providers";
import {
  EditEmbeddingModelDialog,
  type EditableEmbeddingModel,
} from "./edit-embedding-model-dialog";

/**
 * One row in a provider's model table. Whole row is a click target that
 * opens the edit dialog. The mutable fields (display name, chunking,
 * prefixes) can be edited; the immutable identity (wire model id, dim) is
 * shown but not editable — see EmbeddingModelUpdateSchema for the rationale.
 *
 * The leading star toggles the deployment-wide default — filled when this
 * row is the default, empty otherwise. Clicking it does NOT open the edit
 * dialog (the row's click handler is stopped at the button).
 */
export function ModelRow({ model }: { model: EditableEmbeddingModel & { isDefault: boolean } }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [, startTransition] = useTransition();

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
        <TableCell className="pr-4 text-right">
          {model.passagePrefix || model.queryPrefix ? (
            <Badge variant="soft" className="font-mono">
              prefixed
            </Badge>
          ) : (
            <span className="text-muted-foreground text-[11px]">none</span>
          )}
        </TableCell>
      </TableRow>
      <EditEmbeddingModelDialog model={model} open={open} onOpenChange={setOpen} />
    </>
  );
}

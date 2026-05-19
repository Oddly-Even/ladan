"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Pencil, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import { deleteCompletionModelAction } from "@/app/actions/providers";
import {
  EditCompletionModelDialog,
  type EditableCompletionModel,
} from "./edit-completion-model-dialog";

/**
 * One row in a provider's completion-model table. Whole row opens the edit
 * dialog (display name + pricing). The trash button still deletes.
 */
export function CompletionModelRow({ model }: { model: EditableCompletionModel }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  function onDelete(e: React.MouseEvent) {
    e.stopPropagation();
    if (busy) return;
    if (
      !confirm(
        `Delete chat model "${model.name}"? MCP servers referencing it will fail their qa/summarize calls.`,
      )
    )
      return;
    setBusy(true);
    startTransition(async () => {
      try {
        await deleteCompletionModelAction(model.id);
        toast.success("Chat model removed");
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
            {model.name}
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
        <TableCell className="pr-4 text-right">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            aria-label="Delete chat model"
            onClick={onDelete}
            disabled={busy}
          >
            <Trash2 className="size-4" />
          </Button>
        </TableCell>
      </TableRow>
      <EditCompletionModelDialog model={model} open={open} onOpenChange={setOpen} />
    </>
  );
}

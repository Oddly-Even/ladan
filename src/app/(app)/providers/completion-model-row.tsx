"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Pencil, Star, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import {
  deleteCompletionModelAction,
  setCompletionModelDefaultAction,
} from "@/app/actions/providers";
import {
  EditCompletionModelDialog,
  type EditableCompletionModel,
} from "./edit-completion-model-dialog";

export type CompletionModelUsageView = { toolCount: number };

/**
 * One row in a provider's completion-model table. Whole row opens the edit
 * dialog (display name + pricing). The trash button removes the model when
 * no MCP tool references it; otherwise it stays disabled with a tooltip
 * naming the consumer count. The leading star toggles the deployment-wide
 * default — filled when this row is the default.
 */
export function CompletionModelRow({
  model,
  usage,
}: {
  model: EditableCompletionModel & { isDefault: boolean };
  usage: CompletionModelUsageView;
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  const inUse = usage.toolCount > 0;
  const deleteDisabledTitle = inUse
    ? `In use by ${usage.toolCount} MCP tool${
        usage.toolCount === 1 ? "" : "s"
      } — remove or reconfigure them before deleting.`
    : "Delete chat model";

  function onDelete(e: React.MouseEvent) {
    e.stopPropagation();
    if (busy || inUse) return;
    if (!confirm(`Delete chat model "${model.name}"? This cannot be undone.`)) return;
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

  function onToggleDefault(e: React.MouseEvent) {
    e.stopPropagation();
    if (busy || model.isDefault) return;
    setBusy(true);
    startTransition(async () => {
      try {
        await setCompletionModelDefaultAction(model.id);
        toast.success(`Default chat model: ${model.name}`);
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
                  ? "Default for file-workbench MCP servers"
                  : "Set as default for file-workbench MCP servers"
              }
              aria-label={
                model.isDefault
                  ? `${model.name} is the default chat model`
                  : `Set ${model.name} as the default chat model`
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
      <EditCompletionModelDialog model={model} open={open} onOpenChange={setOpen} />
    </>
  );
}

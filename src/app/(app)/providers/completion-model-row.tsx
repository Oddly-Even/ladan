"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { TableCell, TableRow } from "@/components/ui/table";
import { deleteCompletionModelAction } from "@/app/actions/providers";

export type CompletionModelRowData = {
  id: string;
  name: string;
  modelName: string;
};

/**
 * One row in a provider's completion-model table. Display + delete only —
 * the (provider, wire model id) pair is the model's identity, so there's no
 * useful edit beyond renaming, which can wait until operators ask.
 */
export function CompletionModelRow({ model }: { model: CompletionModelRowData }) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [busy, setBusy] = useState(false);

  function onDelete() {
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
    <TableRow>
      <TableCell className="px-4 font-medium tracking-[-0.005em]">{model.name}</TableCell>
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
  );
}

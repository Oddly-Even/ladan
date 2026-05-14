"use client";

import { useState } from "react";
import { Pencil } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { TableCell, TableRow } from "@/components/ui/table";
import {
  EditEmbeddingModelDialog,
  type EditableEmbeddingModel,
} from "./edit-embedding-model-dialog";

/**
 * One row in a provider's model table. Whole row is a click target that
 * opens the edit dialog. The mutable fields (display name, chunking,
 * prefixes) can be edited; the immutable identity (wire model id, dim) is
 * shown but not editable — see EmbeddingModelUpdateSchema for the rationale.
 */
export function ModelRow({ model }: { model: EditableEmbeddingModel }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <TableRow
        onClick={() => setOpen(true)}
        className="group/row cursor-pointer hover:bg-surface-2"
      >
        <TableCell className="px-4 font-medium tracking-[-0.005em]">
          <span className="inline-flex items-center gap-2">
            {model.name}
            <Pencil
              aria-hidden
              strokeWidth={1.75}
              className="size-3 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover/row:opacity-100"
            />
          </span>
        </TableCell>
        <TableCell className="font-mono text-[12px] text-muted-foreground">
          {model.modelName}
        </TableCell>
        <TableCell className="font-mono text-[12px]">{model.dim}</TableCell>
        <TableCell className="font-mono text-[12px] text-muted-foreground">
          {model.chunkSize} · {model.chunkOverlap}
        </TableCell>
        <TableCell className="pr-4 text-right">
          {model.passagePrefix || model.queryPrefix ? (
            <Badge variant="soft" className="font-mono">
              prefixed
            </Badge>
          ) : (
            <span className="text-[11px] text-muted-foreground">none</span>
          )}
        </TableCell>
      </TableRow>
      <EditEmbeddingModelDialog model={model} open={open} onOpenChange={setOpen} />
    </>
  );
}

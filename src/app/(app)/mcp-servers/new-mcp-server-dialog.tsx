"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  TemplatePickerDialog,
  type CollectionOption,
  type CompletionModelOption,
  type EmbeddingModelOption,
} from "./_components/template-picker-dialog";
import type { TemplateForUi } from "@/app/actions/mcp-templates";

/**
 * "+ New MCP server" entry-point. Wraps the shared `TemplatePickerDialog`
 * with no filter or pre-fill — operator picks any template and fills its
 * parameters from scratch. The dialog itself handles the bearer-store +
 * redirect on success.
 */
export function NewMcpServerDialog({
  templates,
  collections,
  completionModels,
  embeddingModels,
  defaultEmbeddingModelId,
  defaultCompletionModelId,
}: {
  templates: TemplateForUi[];
  collections: CollectionOption[];
  completionModels: CompletionModelOption[];
  embeddingModels: EmbeddingModelOption[];
  defaultEmbeddingModelId?: string;
  defaultCompletionModelId?: string;
}) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <Button onClick={() => setOpen(true)} disabled={templates.length === 0}>
        + New MCP server
      </Button>
      <TemplatePickerDialog
        open={open}
        onOpenChange={setOpen}
        templates={templates}
        collections={collections}
        completionModels={completionModels}
        embeddingModels={embeddingModels}
        defaultEmbeddingModelId={defaultEmbeddingModelId}
        defaultCompletionModelId={defaultCompletionModelId}
      />
    </>
  );
}

"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  TemplatePickerDialog,
  type CollectionOption,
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
}: {
  templates: TemplateForUi[];
  collections: CollectionOption[];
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
      />
    </>
  );
}

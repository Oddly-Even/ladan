"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Pencil } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";
import { updateServerParametersAction } from "@/app/actions/mcp-templates";
import type { TemplateForUi } from "@/app/actions/mcp-templates";
import type { McpTemplateParameter } from "@/lib/mcp/templates";
import type { CollectionOption } from "../../_components/template-picker-dialog";

/**
 * Read-only view of a template-backed server's configuration, with an
 * Edit affordance that re-uses the same parameter form as the create flow.
 *
 * The tools list rendered below this panel comes from the (server-side)
 * template materialization, so it always reflects the current
 * `parameter_values` — operators don't get a stale view.
 */
export function TemplateConfigPanel({
  serverSlug,
  template,
  parameterValues,
  collections,
}: {
  serverSlug: string;
  template: TemplateForUi;
  parameterValues: Record<string, unknown>;
  collections: CollectionOption[];
}) {
  const [editing, setEditing] = useState(false);

  return (
    <div className="grid gap-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-base font-medium tracking-[-0.01em]">Configuration</h2>
        <Button size="sm" variant="outline" onClick={() => setEditing(true)}>
          <Pencil className="size-3" /> Edit
        </Button>
      </div>
      <Card className="grid gap-3 px-4 py-3">
        {Object.entries(template.parameters).map(([key, decl]) => (
          <ParameterValueDisplay
            key={key}
            paramKey={key}
            decl={decl}
            value={parameterValues[key]}
            collections={collections}
          />
        ))}
      </Card>

      <EditDialog
        open={editing}
        onOpenChange={setEditing}
        serverSlug={serverSlug}
        template={template}
        parameterValues={parameterValues}
        collections={collections}
      />
    </div>
  );
}

function ParameterValueDisplay({
  paramKey,
  decl,
  value,
  collections,
}: {
  paramKey: string;
  decl: McpTemplateParameter;
  value: unknown;
  collections: CollectionOption[];
}) {
  return (
    <div className="grid gap-1">
      <div className="flex items-baseline gap-2">
        <span className="text-[11px] uppercase tracking-wide text-muted-foreground">
          {decl.label}
        </span>
        <code className="font-mono text-[10px] text-muted-foreground">{paramKey}</code>
      </div>
      <div className="flex flex-wrap items-center gap-1">
        {renderValue(decl, value, collections)}
      </div>
    </div>
  );
}

function renderValue(
  decl: McpTemplateParameter,
  value: unknown,
  collections: CollectionOption[],
): React.ReactNode {
  if (value === undefined || value === null) {
    return <span className="text-[12px] italic text-muted-foreground">(not set)</span>;
  }
  switch (decl.type) {
    case "collection_list": {
      const slugs = Array.isArray(value) ? (value as string[]) : [];
      if (slugs.length === 0)
        return <span className="text-[12px] italic text-muted-foreground">(none)</span>;
      return slugs.map((slug) => {
        const c = collections.find((x) => x.slug === slug);
        return (
          <Badge key={slug} variant="soft" className="font-mono text-[11px]">
            {c?.name ?? slug}
          </Badge>
        );
      });
    }
    default:
      return (
        <code className="font-mono text-[12px]">{JSON.stringify(value)}</code>
      );
  }
}

function EditDialog(props: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  serverSlug: string;
  template: TemplateForUi;
  parameterValues: Record<string, unknown>;
  collections: CollectionOption[];
}) {
  // Mount the form only while open so each opening starts from the latest
  // parameterValues prop — no Effect-driven reset needed.
  return (
    <Dialog open={props.open} onOpenChange={props.onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {props.open ? <EditDialogForm {...props} /> : null}
      </DialogContent>
    </Dialog>
  );
}

function EditDialogForm({
  onOpenChange,
  serverSlug,
  template,
  parameterValues,
  collections,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  serverSlug: string;
  template: TemplateForUi;
  parameterValues: Record<string, unknown>;
  collections: CollectionOption[];
}) {
  const router = useRouter();
  const [values, setValues] = useState<Record<string, unknown>>(parameterValues);
  const [submitting, setSubmitting] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      await updateServerParametersAction(serverSlug, { parameterValues: values });
      toast.success("Configuration updated");
      router.refresh();
      onOpenChange(false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update configuration");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>Edit configuration</DialogTitle>
        <DialogDescription>
          Update the parameter values for this template-backed server. The tool surface
          re-derives on the next request.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={onSubmit} className="grid gap-4">
        {Object.entries(template.parameters).map(([key, decl]) => (
          <EditField
            key={key}
            paramKey={key}
            decl={decl}
            value={values[key]}
            collections={collections}
            onChange={(v) => setValues((prev) => ({ ...prev, [key]: v }))}
          />
        ))}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="submit" disabled={submitting}>
            {submitting ? "Saving…" : "Save"}
          </Button>
        </DialogFooter>
      </form>
    </>
  );
}

function EditField({
  paramKey,
  decl,
  value,
  collections,
  onChange,
}: {
  paramKey: string;
  decl: McpTemplateParameter;
  value: unknown;
  collections: CollectionOption[];
  onChange: (next: unknown) => void;
}) {
  switch (decl.type) {
    case "collection_list":
      return (
        <CollectionListEdit
          paramKey={paramKey}
          decl={decl}
          value={Array.isArray(value) ? (value as string[]) : []}
          collections={collections}
          onChange={onChange}
        />
      );
    default:
      return (
        <p className="text-[12px] text-destructive">
          Unsupported parameter type: <code>{decl.type}</code>
        </p>
      );
  }
}

function CollectionListEdit({
  paramKey,
  decl,
  value,
  collections,
  onChange,
}: {
  paramKey: string;
  decl: Extract<McpTemplateParameter, { type: "collection_list" }>;
  value: string[];
  collections: CollectionOption[];
  onChange: (next: string[]) => void;
}) {
  const selected = new Set(value);
  const pinnedModelId =
    selected.size === 0
      ? null
      : collections.find((c) => selected.has(c.slug))?.embeddingModelId ?? null;

  function toggle(slug: string) {
    const next = new Set(selected);
    if (next.has(slug)) next.delete(slug);
    else next.add(slug);
    onChange([...next]);
  }

  return (
    <div className="grid gap-2">
      <Label htmlFor={paramKey}>
        {decl.label}
        {decl.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {decl.description ? (
        <p className="text-[11px] text-muted-foreground">{decl.description}</p>
      ) : null}
      <div className="grid max-h-60 gap-1 overflow-y-auto rounded-md border border-border p-1">
        {collections.map((c) => {
          const isChecked = selected.has(c.slug);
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
            >
              <CheckboxPrimitive.Root
                checked={isChecked}
                disabled={incompatible}
                onCheckedChange={() => toggle(c.slug)}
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
        })}
      </div>
    </div>
  );
}

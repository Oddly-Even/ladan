"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Checkbox as CheckboxPrimitive } from "@base-ui/react/checkbox";
import { Check, ChevronLeft } from "lucide-react";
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
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { createServerFromTemplateAction } from "@/app/actions/mcp-templates";
import type { TemplateForUi } from "@/app/actions/mcp-templates";
import type { McpTemplateParameter } from "@/lib/mcp/templates";

export type CollectionOption = {
  id: string;
  slug: string;
  name: string;
  embeddingModelId: string;
  modelName: string;
  dim: number;
};

/**
 * Two-step dialog for instantiating an MCP server from a template.
 *
 *   Step 1 — pick a template (filtered by `templateFilter` if provided).
 *   Step 2 — fill slug + name + the template's declared parameters.
 *
 * Used by both `+ New MCP server` (no filter, default to first template)
 * and `+ Expose as MCP` on a Collection page (filter to templates with at
 * least one collection_* parameter, pre-fill the Collection).
 *
 * On submit, calls `createServerFromTemplateAction`, stores the cleartext
 * bearer in sessionStorage under the server slug, and navigates to the
 * server detail page where `BearerRevealBanner` surfaces it once.
 */
export function TemplatePickerDialog({
  open,
  onOpenChange,
  templates,
  collections,
  initialParameterValues,
  templateFilter,
  triggerLabel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: TemplateForUi[];
  collections: CollectionOption[];
  initialParameterValues?: Record<string, unknown>;
  templateFilter?: (t: TemplateForUi) => boolean;
  triggerLabel?: string;
}) {
  const eligible = useMemo(
    () => (templateFilter ? templates.filter(templateFilter) : templates),
    [templates, templateFilter],
  );

  const router = useRouter();
  const [step, setStep] = useState<1 | 2>(1);
  const [templateId, setTemplateId] = useState<string>(eligible[0]?.id ?? "");
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [paramValues, setParamValues] = useState<Record<string, unknown>>(
    initialParameterValues ?? {},
  );
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) {
      // Reset state when the dialog closes (delayed so the close animation
      // doesn't show flicker on top of the reset).
      setTimeout(() => {
        setStep(1);
        setTemplateId(eligible[0]?.id ?? "");
        setSlug("");
        setName("");
        setParamValues(initialParameterValues ?? {});
        setSubmitting(false);
      }, 200);
    }
  }, [open, eligible, initialParameterValues]);

  const selectedTemplate = eligible.find((t) => t.id === templateId) ?? null;

  function onCollectionsParamChange(paramKey: string, slugs: string[]) {
    setParamValues((prev) => ({ ...prev, [paramKey]: slugs }));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTemplate) return;
    setSubmitting(true);
    try {
      const created = await createServerFromTemplateAction({
        slug,
        name,
        templateId: selectedTemplate.id,
        parameterValues: paramValues,
      });
      if (typeof window !== "undefined") {
        window.sessionStorage.setItem(`mcp-bearer:${created.slug}`, created.mcpBearerToken);
      }
      onOpenChange(false);
      router.push(`/mcp-servers/${created.slug}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to create MCP server");
      setSubmitting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        {step === 1 ? (
          <>
            <DialogHeader>
              <DialogTitle>{triggerLabel ?? "New MCP server"}</DialogTitle>
              <DialogDescription>
                Pick a template — a code-defined recipe for the server's tool surface. The next
                step asks for the template's parameters.
              </DialogDescription>
            </DialogHeader>
            {eligible.length === 0 ? (
              <p className="text-[12px] text-muted-foreground">
                No templates match this context.
              </p>
            ) : (
              <ul className="grid max-h-72 gap-1 overflow-y-auto">
                {eligible.map((t) => (
                  <li key={t.id}>
                    <button
                      type="button"
                      onClick={() => setTemplateId(t.id)}
                      className={cn(
                        "grid w-full gap-1 rounded-md border px-3 py-2.5 text-left transition-colors",
                        t.id === templateId
                          ? "border-brand bg-brand-muted"
                          : "border-border hover:bg-surface-2",
                      )}
                    >
                      <div className="flex items-center gap-2">
                        <span className="font-medium tracking-[-0.005em]">{t.name}</span>
                        <Badge variant="outline" className="font-mono text-[10px]">
                          {t.id}
                        </Badge>
                      </div>
                      <p className="text-[12px] text-muted-foreground">{t.description}</p>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <DialogFooter>
              <Button variant="ghost" onClick={() => onOpenChange(false)}>
                Cancel
              </Button>
              <Button onClick={() => setStep(2)} disabled={!selectedTemplate}>
                Next
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setStep(1)}
                  className="inline-flex size-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-surface-2 hover:text-foreground"
                  aria-label="Back"
                >
                  <ChevronLeft className="size-4" />
                </button>
                <DialogTitle>{selectedTemplate?.name}</DialogTitle>
              </div>
              <DialogDescription>{selectedTemplate?.description}</DialogDescription>
            </DialogHeader>
            <form onSubmit={onSubmit} className="grid gap-4">
              <div className="grid gap-2">
                <Label htmlFor="t-slug">Slug</Label>
                <Input
                  id="t-slug"
                  required
                  pattern="^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$"
                  placeholder="sundsvall-public"
                  value={slug}
                  onChange={(e) => setSlug(e.target.value)}
                />
                <p className="text-[11px] text-muted-foreground">
                  Part of the MCP URL ({`/mcp/{slug}`}); immutable after create.
                </p>
              </div>
              <div className="grid gap-2">
                <Label htmlFor="t-name">Name</Label>
                <Input
                  id="t-name"
                  required
                  placeholder="Sundsvall public MCP"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                />
              </div>

              {selectedTemplate
                ? Object.entries(selectedTemplate.parameters).map(([key, decl]) => (
                    <ParameterField
                      key={key}
                      name={key}
                      decl={decl}
                      value={paramValues[key]}
                      collections={collections}
                      onCollectionsChange={(slugs) => onCollectionsParamChange(key, slugs)}
                    />
                  ))
                : null}

              <DialogFooter>
                <Button type="button" variant="ghost" onClick={() => setStep(1)}>
                  Back
                </Button>
                <Button type="submit" disabled={submitting || !slug || !name}>
                  {submitting ? "Creating…" : "Create"}
                </Button>
              </DialogFooter>
            </form>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

// ---------------------------------------------------------------------------
// Parameter field renderer — switches on parameter type
// ---------------------------------------------------------------------------

function ParameterField({
  name,
  decl,
  value,
  collections,
  onCollectionsChange,
}: {
  name: string;
  decl: McpTemplateParameter;
  value: unknown;
  collections: CollectionOption[];
  onCollectionsChange: (slugs: string[]) => void;
}) {
  switch (decl.type) {
    case "collection_list":
      return (
        <CollectionListField
          name={name}
          decl={decl}
          value={Array.isArray(value) ? (value as string[]) : []}
          collections={collections}
          onChange={onCollectionsChange}
        />
      );
    // Future: collection_single, secret, string, number, boolean
    default:
      return (
        <p className="text-[12px] text-destructive">
          Unsupported parameter type: <code>{decl.type}</code>
        </p>
      );
  }
}

function CollectionListField({
  name,
  decl,
  value,
  collections,
  onChange,
}: {
  name: string;
  decl: Extract<McpTemplateParameter, { type: "collection_list" }>;
  value: string[];
  collections: CollectionOption[];
  onChange: (slugs: string[]) => void;
}) {
  const selected = new Set(value);

  // Same embedding-model invariant as SearchToolDialog: once one collection
  // is picked, incompatible ones gray out.
  const pinnedModelId = useMemo<string | null>(() => {
    if (selected.size === 0) return null;
    const first = collections.find((c) => selected.has(c.slug));
    return first?.embeddingModelId ?? null;
  }, [selected, collections]);

  function toggle(slug: string) {
    const next = new Set(selected);
    if (next.has(slug)) next.delete(slug);
    else next.add(slug);
    onChange([...next]);
  }

  return (
    <div className="grid gap-2">
      <div className="flex items-baseline justify-between">
        <Label>
          {decl.label}
          {decl.required ? <span className="text-destructive"> *</span> : null}
        </Label>
        {pinnedModelId ? (
          <span className="text-[11px] text-muted-foreground">
            Pinned to:{" "}
            <span className="font-mono">
              {collections.find((c) => c.embeddingModelId === pinnedModelId)?.modelName ?? ""}
            </span>
          </span>
        ) : null}
      </div>
      {decl.description ? (
        <p className="text-[11px] text-muted-foreground">{decl.description}</p>
      ) : null}
      <div className="grid max-h-60 gap-1 overflow-y-auto rounded-md border border-border p-1">
        {collections.length === 0 ? (
          <div className="py-6 text-center text-xs text-muted-foreground">
            No Collections exist yet.
          </div>
        ) : (
          collections.map((c) => {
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
                title={
                  incompatible
                    ? "Different embedding model — create a separate server"
                    : undefined
                }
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
          })
        )}
      </div>
      <p className="text-[11px] text-muted-foreground">
        {selected.size} selected{decl.minItems ? ` (min ${decl.minItems})` : ""}
      </p>
    </div>
  );
}

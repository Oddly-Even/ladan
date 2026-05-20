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

export type CompletionModelOption = {
  id: string;
  name: string;
  modelName: string;
  providerCredentialId: string;
};

export type EmbeddingModelOption = {
  id: string;
  name: string;
  modelName: string;
  dim: number;
  providerCredentialId: string;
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
  completionModels = [],
  embeddingModels = [],
  defaultEmbeddingModelId,
  defaultCompletionModelId,
  initialParameterValues,
  templateFilter,
  triggerLabel,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  templates: TemplateForUi[];
  collections: CollectionOption[];
  completionModels?: CompletionModelOption[];
  embeddingModels?: EmbeddingModelOption[];
  /** Pre-fills `embedding_model_single` params for any selected template. */
  defaultEmbeddingModelId?: string;
  /** Pre-fills `completion_model_single` params for any selected template. */
  defaultCompletionModelId?: string;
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

  // Derived view of parameter values that overlays deployment-wide model
  // defaults for any `embedding_model_single` / `completion_model_single`
  // param the operator hasn't filled in. Re-derived per render (cheap —
  // template parameter sets are tiny), so flipping templates immediately
  // shows the right pre-fill without an effect. Operator edits override
  // because `paramValues` is spread last.
  const effectiveParamValues = useMemo<Record<string, unknown>>(() => {
    if (!selectedTemplate) return paramValues;
    const seeded: Record<string, unknown> = {};
    for (const [key, decl] of Object.entries(selectedTemplate.parameters)) {
      if (decl.type === "embedding_model_single" && defaultEmbeddingModelId) {
        seeded[key] = defaultEmbeddingModelId;
      } else if (decl.type === "completion_model_single" && defaultCompletionModelId) {
        seeded[key] = defaultCompletionModelId;
      }
    }
    return { ...seeded, ...paramValues };
  }, [selectedTemplate, paramValues, defaultEmbeddingModelId, defaultCompletionModelId]);

  function onParamChange(paramKey: string, value: unknown) {
    setParamValues((prev) => ({ ...prev, [paramKey]: value }));
  }

  // Defaults aren't backfilled into state — fields show them via the
  // derived `effectiveParamValues` above. The submitted payload uses the
  // derived values too, so the seeded default lands on the server even if
  // the operator never touched the field. Other parameter defaults (e.g.
  // `defaultValue` on number fields) still flow through the template's
  // server-side schema.

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedTemplate) return;
    setSubmitting(true);
    try {
      const created = await createServerFromTemplateAction({
        slug,
        name,
        templateId: selectedTemplate.id,
        parameterValues: effectiveParamValues,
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
      <DialogContent className="flex max-h-[85vh] flex-col sm:max-w-md">
        {step === 1 ? (
          <>
            <DialogHeader>
              <div className="flex items-baseline justify-between gap-3">
                <DialogTitle>{triggerLabel ?? "New MCP server"}</DialogTitle>
                <span className="text-muted-foreground font-mono text-[10px] tracking-wide uppercase">
                  Step 1 / 2
                </span>
              </div>
              <DialogDescription>
                Templates are pre-built server types that define which tools the MCP exposes
                (semantic search, document retrieval, custom integrations). Pick one — the next step
                asks for its parameters.
              </DialogDescription>
            </DialogHeader>
            <div className="grid gap-2">
              <div className="text-muted-foreground font-mono text-[10px] tracking-wide uppercase">
                Available templates ({eligible.length})
              </div>
              {eligible.length === 0 ? (
                <p className="border-border-subtle text-muted-foreground rounded-md border border-dashed px-3 py-6 text-center text-[12px]">
                  No templates match this context.
                </p>
              ) : (
                <ul className="grid max-h-72 gap-2 overflow-y-auto">
                  {eligible.map((t) => {
                    const isSelected = t.id === templateId;
                    return (
                      <li key={t.id}>
                        <button
                          type="button"
                          onClick={() => setTemplateId(t.id)}
                          aria-pressed={isSelected}
                          className={cn(
                            "grid w-full grid-cols-[auto_1fr_auto] items-start gap-3 rounded-lg border px-3 py-3 text-left transition-colors",
                            isSelected
                              ? "border-brand bg-brand-muted ring-brand/30 ring-1"
                              : "border-border hover:bg-surface-2",
                          )}
                        >
                          <span
                            aria-hidden
                            className={cn(
                              "mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border-2 transition-colors",
                              isSelected ? "border-brand" : "border-border-strong",
                            )}
                          >
                            {isSelected ? <span className="bg-brand size-2 rounded-full" /> : null}
                          </span>
                          <div className="grid min-w-0 gap-1">
                            <span className="font-medium tracking-[-0.005em]">{t.name}</span>
                            <p className="text-muted-foreground text-[12px] leading-snug">
                              {t.description}
                            </p>
                          </div>
                          <code className="text-muted-foreground mt-0.5 self-start font-mono text-[10px]">
                            {t.id}
                          </code>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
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
              <div className="flex items-baseline justify-between gap-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setStep(1)}
                    className="text-muted-foreground hover:bg-surface-2 hover:text-foreground inline-flex size-6 items-center justify-center rounded-md transition-colors"
                    aria-label="Back to template selection"
                  >
                    <ChevronLeft className="size-4" />
                  </button>
                  <DialogTitle>Configure {selectedTemplate?.name}</DialogTitle>
                </div>
                <span className="text-muted-foreground font-mono text-[10px] tracking-wide uppercase">
                  Step 2 / 2
                </span>
              </div>
              <DialogDescription>
                <span className="inline-flex items-center gap-1.5">
                  <Badge variant="soft" className="font-mono text-[10px]">
                    template: {selectedTemplate?.id}
                  </Badge>
                </span>
                <span className="ml-2">{selectedTemplate?.description}</span>
              </DialogDescription>
            </DialogHeader>
            <form onSubmit={onSubmit} className="flex min-h-0 flex-1 flex-col gap-4">
              <div className="-mr-2 grid min-h-0 flex-1 gap-4 overflow-y-auto pr-2">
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
                  <p className="text-muted-foreground text-[11px]">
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
                        decl={decl}
                        value={effectiveParamValues[key]}
                        collections={collections}
                        completionModels={completionModels}
                        embeddingModels={embeddingModels}
                        onChange={(v) => onParamChange(key, v)}
                      />
                    ))
                  : null}
              </div>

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
  decl,
  value,
  collections,
  completionModels,
  embeddingModels,
  onChange,
}: {
  decl: McpTemplateParameter;
  value: unknown;
  collections: CollectionOption[];
  completionModels: CompletionModelOption[];
  embeddingModels: EmbeddingModelOption[];
  onChange: (value: unknown) => void;
}) {
  switch (decl.type) {
    case "collection_list":
      return (
        <CollectionListField
          decl={decl}
          value={Array.isArray(value) ? (value as string[]) : []}
          collections={collections}
          onChange={onChange}
        />
      );
    case "string":
      return (
        <StringField
          decl={decl}
          value={typeof value === "string" ? value : ""}
          onChange={onChange}
        />
      );
    case "number":
      return (
        <NumberField
          decl={decl}
          value={typeof value === "number" ? value : undefined}
          onChange={onChange}
        />
      );
    case "completion_model_single":
      return (
        <CompletionModelSingleField
          decl={decl}
          value={typeof value === "string" ? value : ""}
          options={completionModels}
          onChange={onChange}
        />
      );
    case "embedding_model_single":
      return (
        <EmbeddingModelSingleField
          decl={decl}
          value={typeof value === "string" ? value : ""}
          options={embeddingModels}
          onChange={onChange}
        />
      );
    // Future: collection_single, secret, boolean
    default:
      return (
        <p className="text-destructive text-[12px]">
          Unsupported parameter type: <code>{decl.type}</code>
        </p>
      );
  }
}

function EmbeddingModelSingleField({
  decl,
  value,
  options,
  onChange,
}: {
  decl: Extract<McpTemplateParameter, { type: "embedding_model_single" }>;
  value: string;
  options: EmbeddingModelOption[];
  onChange: (id: string) => void;
}) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={`param-${decl.label}`}>
        {decl.label}
        {decl.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      {options.length === 0 ? (
        <p className="text-destructive text-[11px]">
          No embedding models registered yet — add one under Providers first.
        </p>
      ) : (
        <select
          id={`param-${decl.label}`}
          required={decl.required ?? false}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="border-border bg-background h-9 rounded-md border px-3 text-sm"
        >
          <option value="">Select an embedding model…</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name} ({o.modelName}, {o.dim}d)
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function CompletionModelSingleField({
  decl,
  value,
  options,
  onChange,
}: {
  decl: Extract<McpTemplateParameter, { type: "completion_model_single" }>;
  value: string;
  options: CompletionModelOption[];
  onChange: (id: string) => void;
}) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={`param-${decl.label}`}>
        {decl.label}
        {decl.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      {options.length === 0 ? (
        <p className="text-destructive text-[11px]">
          No chat models registered yet — add one under Providers first.
        </p>
      ) : (
        <select
          id={`param-${decl.label}`}
          required={decl.required ?? false}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="border-border bg-background h-9 rounded-md border px-3 text-sm"
        >
          <option value="">Select a chat model…</option>
          {options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.name} ({o.modelName})
            </option>
          ))}
        </select>
      )}
    </div>
  );
}

function StringField({
  decl,
  value,
  onChange,
}: {
  decl: Extract<McpTemplateParameter, { type: "string" }>;
  value: string;
  onChange: (v: string) => void;
}) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={`param-${decl.label}`}>
        {decl.label}
        {decl.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      <Input
        id={`param-${decl.label}`}
        required={decl.required ?? false}
        pattern={decl.pattern}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={decl.defaultValue ?? ""}
      />
    </div>
  );
}

function NumberField({
  decl,
  value,
  onChange,
}: {
  decl: Extract<McpTemplateParameter, { type: "number" }>;
  value: number | undefined;
  onChange: (v: number | undefined) => void;
}) {
  return (
    <div className="grid gap-2">
      <Label htmlFor={`param-${decl.label}`}>
        {decl.label}
        {decl.required ? <span className="text-destructive"> *</span> : null}
      </Label>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      <Input
        id={`param-${decl.label}`}
        type="number"
        required={decl.required ?? false}
        min={decl.min}
        max={decl.max}
        value={value === undefined ? "" : value}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === "") {
            onChange(undefined);
            return;
          }
          const n = Number(raw);
          onChange(Number.isFinite(n) ? n : undefined);
        }}
        placeholder={decl.defaultValue !== undefined ? String(decl.defaultValue) : undefined}
      />
    </div>
  );
}

function CollectionListField({
  decl,
  value,
  collections,
  onChange,
}: {
  decl: Extract<McpTemplateParameter, { type: "collection_list" }>;
  value: string[];
  collections: CollectionOption[];
  onChange: (slugs: string[]) => void;
}) {
  const selected = useMemo(() => new Set(value), [value]);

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
          <span className="text-muted-foreground text-[11px]">
            Pinned to:{" "}
            <span className="font-mono">
              {collections.find((c) => c.embeddingModelId === pinnedModelId)?.modelName ?? ""}
            </span>
          </span>
        ) : null}
      </div>
      {decl.description ? (
        <p className="text-muted-foreground text-[11px]">{decl.description}</p>
      ) : null}
      <div className="border-border grid max-h-60 gap-1 overflow-y-auto rounded-md border p-1">
        {collections.length === 0 ? (
          <div className="text-muted-foreground py-6 text-center text-xs">
            No Collections exist yet.
          </div>
        ) : (
          collections.map((c) => {
            const isChecked = selected.has(c.slug);
            const incompatible =
              pinnedModelId !== null && c.embeddingModelId !== pinnedModelId && !isChecked;
            return (
              <label
                key={c.id}
                className={cn(
                  "flex items-start gap-2 rounded-md px-2 py-1.5 text-sm transition-colors",
                  incompatible
                    ? "cursor-not-allowed opacity-50"
                    : "hover:bg-surface-2 cursor-pointer",
                )}
                title={
                  incompatible ? "Different embedding model — create a separate server" : undefined
                }
              >
                <CheckboxPrimitive.Root
                  checked={isChecked}
                  disabled={incompatible}
                  onCheckedChange={() => toggle(c.slug)}
                  className={cn(
                    "border-border bg-background mt-0.5 flex size-4 shrink-0 items-center justify-center rounded border transition-colors",
                    "data-checked:border-brand data-checked:bg-brand",
                    "focus-visible:ring-brand-ring focus-visible:ring-[3px] focus-visible:outline-none",
                    incompatible && "pointer-events-none",
                  )}
                >
                  <CheckboxPrimitive.Indicator className="text-brand-foreground">
                    <Check className="size-3" strokeWidth={3} />
                  </CheckboxPrimitive.Indicator>
                </CheckboxPrimitive.Root>
                <div className="grid min-w-0 gap-0.5">
                  <div className="flex items-center gap-2">
                    <span className="truncate font-medium">{c.name}</span>
                    <Badge variant="outline" className="font-mono text-[10px]">
                      {c.dim}d
                    </Badge>
                  </div>
                  <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 font-mono text-[11px]">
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
      <p className="text-muted-foreground text-[11px]">
        {selected.size} selected{decl.minItems ? ` (min ${decl.minItems})` : ""}
      </p>
    </div>
  );
}

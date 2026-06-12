"use client";

/**
 * Field renderers for a single template parameter, extracted from
 * `TemplateParameterForm` so both the per-toggle config areas and the
 * Avancerat rows share one implementation:
 *
 * - `ParamControl` — just the input control for a declaration (model select,
 *   number, presets segmented control, string/secret, boolean switch). Used
 *   directly by rows that place the control themselves (e.g. in `ItemActions`).
 * - `ParamField` — label (+ ⓘ description popover) above the control, the
 *   compact layout used inside an enabled toggle's config footer. Handles the
 *   opt-in rerank reveal ("+ Lägg till rerank") with state lifted to the
 *   caller, since reveal spans the whole form.
 */
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { ModelSelect, type ModelSelectOption } from "./model-select";
import { FieldInfo } from "./field-info";
import { getTemplateParameterOperatorCopy } from "./template-operator-copy";
import type { McpTemplateParameter } from "@/lib/mcp/templates";

export type TemplateModelOptions = {
  completion: ModelSelectOption[];
  rerank: ModelSelectOption[];
  embedding: ModelSelectOption[];
  transcription: ModelSelectOption[];
};

/** Derived (collection-bound) and explicitly hidden params never render. */
export function isRenderable(decl: McpTemplateParameter): boolean {
  if ("hidden" in decl && decl.hidden) return false;
  if (decl.type === "embedding_model_single" && decl.deriveFromCollections) return false;
  return true;
}

export function ParamControl({
  paramKey,
  decl,
  value,
  onChange,
  modelOptions,
  disabled,
}: {
  paramKey: string;
  decl: McpTemplateParameter;
  value: unknown;
  onChange: (value: unknown) => void;
  modelOptions: TemplateModelOptions;
  disabled?: boolean;
}) {
  const tc = useTranslations("McpServers.config");

  if (decl.type === "boolean") {
    const on = decl.locked ? decl.defaultValue !== false : value === true;
    return (
      <Switch
        id={`p-${paramKey}`}
        checked={on}
        disabled={disabled || decl.locked}
        onCheckedChange={(c) => onChange(c)}
      />
    );
  }

  if (decl.type === "number" && decl.presets && decl.presets.length > 0) {
    const presets = decl.presets;
    const active = typeof value === "number" ? value : (decl.defaultValue ?? presets[0]);
    return (
      <ButtonGroup>
        {presets.map((p) => (
          <Button
            key={p}
            type="button"
            size="sm"
            variant={p === active ? "default" : "outline"}
            disabled={disabled}
            onClick={() => onChange(p)}
          >
            {p === 0 ? tc("samplingOff") : String(p)}
          </Button>
        ))}
      </ButtonGroup>
    );
  }

  if (
    decl.type === "completion_model_single" ||
    decl.type === "embedding_model_single" ||
    decl.type === "transcription_model_single" ||
    decl.type === "rerank_model_single"
  ) {
    const options =
      decl.type === "completion_model_single"
        ? modelOptions.completion
        : decl.type === "embedding_model_single"
          ? modelOptions.embedding
          : decl.type === "transcription_model_single"
            ? modelOptions.transcription
            : modelOptions.rerank;
    const required = "required" in decl && decl.required === true;
    return (
      <ModelSelect
        id={`p-${paramKey}`}
        value={typeof value === "string" ? value : ""}
        options={options}
        placeholder={tc("modelPlaceholder")}
        clearLabel={required ? undefined : tc("modelClear")}
        onChange={(id) => onChange(id || undefined)}
      />
    );
  }

  if (decl.type === "number") {
    return (
      <Input
        id={`p-${paramKey}`}
        type="number"
        min={decl.min}
        max={decl.max}
        className="max-w-40"
        value={typeof value === "number" ? value : (decl.defaultValue ?? "")}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))}
      />
    );
  }

  // string / secret / municipality fallback
  return (
    <Input
      id={`p-${paramKey}`}
      type={decl.type === "secret" ? "password" : "text"}
      value={typeof value === "string" ? value : ""}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}

export function ParamField({
  templateId,
  paramKey,
  decl,
  value,
  onChange,
  modelOptions,
  disabled,
  rerankRevealed,
  onRerankRevealedChange,
}: {
  templateId: string;
  paramKey: string;
  decl: McpTemplateParameter;
  value: unknown;
  onChange: (value: unknown) => void;
  modelOptions: TemplateModelOptions;
  disabled?: boolean;
  /** Reveal state for `rerank_model_single` params; lifted to the form. */
  rerankRevealed?: boolean;
  onRerankRevealedChange?: (open: boolean) => void;
}) {
  const tp = useTranslations("McpServers.templateParameters");
  const tc = useTranslations("McpServers.config");

  if (!isRenderable(decl)) return null;
  const copy = getTemplateParameterOperatorCopy(tp, templateId, paramKey, decl);

  if (decl.type === "rerank_model_single") {
    const strValue = typeof value === "string" ? value : "";
    const open = (rerankRevealed ?? false) || strValue.length > 0;
    if (!open) {
      return (
        <div className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground h-7 px-2"
            disabled={disabled}
            onClick={() => onRerankRevealedChange?.(true)}
          >
            <Plus className="size-3.5" />
            {tc("addRerank")}
          </Button>
          <FieldInfo ariaLabel={copy.label} text={copy.description} />
        </div>
      );
    }
    return (
      <div className="grid gap-1.5">
        <span className="flex items-center gap-1.5">
          <Label htmlFor={`p-${paramKey}`}>{copy.label}</Label>
          <FieldInfo ariaLabel={copy.label} text={copy.description} />
        </span>
        <ModelSelect
          id={`p-${paramKey}`}
          value={strValue}
          options={modelOptions.rerank}
          placeholder={tc("modelPlaceholder")}
          clearLabel={tc("modelClear")}
          onChange={(id) => {
            onChange(id || undefined);
            if (!id) onRerankRevealedChange?.(false);
          }}
        />
      </div>
    );
  }

  if (decl.type === "boolean") {
    return (
      <div className="flex items-start justify-between gap-3">
        <span className="flex items-center gap-1.5">
          <Label htmlFor={`p-${paramKey}`}>{copy.label}</Label>
          <FieldInfo ariaLabel={copy.label} text={copy.description} />
        </span>
        <ParamControl
          paramKey={paramKey}
          decl={decl}
          value={value}
          onChange={onChange}
          modelOptions={modelOptions}
          disabled={disabled}
        />
      </div>
    );
  }

  return (
    <div className="grid gap-1.5">
      <span className="flex items-center gap-1.5">
        <Label htmlFor={`p-${paramKey}`}>{copy.label}</Label>
        <FieldInfo ariaLabel={copy.label} text={copy.description} />
      </span>
      <ParamControl
        paramKey={paramKey}
        decl={decl}
        value={value}
        onChange={onChange}
        modelOptions={modelOptions}
        disabled={disabled}
      />
    </div>
  );
}

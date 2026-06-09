"use client";

/**
 * Generic editor for an MCP template's parameters — the one form behind both
 * "create endpoint" (the wizard) and "edit endpoint" (the detail-page card).
 *
 * Layout is driven by `template.capabilities` (serialized server-side): data
 * sources (collections), tool toggles + their model dependents, and core
 * settings. Descriptions live behind a ⓘ popover (not inline), capability
 * toggles with config render as expandable rows while config-less toggles pack
 * into a compact grid, rerank pickers are opt-in, and a number param with
 * `presets` renders as a segmented control. Required-model enforcement is left
 * to the server action's validation (the caller surfaces the error).
 */
import { useState } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { ButtonGroup } from "@/components/ui/button-group";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Checkbox } from "@/components/ui/checkbox";
import { ModelSelect, type ModelSelectOption } from "./model-select";
import { FieldInfo } from "./field-info";
import { getTemplateParameterOperatorCopy } from "./template-operator-copy";
import type { TemplateForUi } from "@/app/actions/mcp-templates";
import type { McpTemplateParameter } from "@/lib/mcp/templates";

export type TemplateModelOptions = {
  completion: ModelSelectOption[];
  rerank: ModelSelectOption[];
  embedding: ModelSelectOption[];
  transcription: ModelSelectOption[];
};
export type TemplateCollectionOption = { slug: string; name: string };

type ParamEntry = [string, McpTemplateParameter];
export type TemplateFormSection = "collections" | "config" | "all";

/** Derived (collection-bound) and explicitly hidden params never render. */
function isRenderable(decl: McpTemplateParameter): boolean {
  if ("hidden" in decl && decl.hidden) return false;
  if (decl.type === "embedding_model_single" && decl.deriveFromCollections) return false;
  return true;
}

export function TemplateParameterForm({
  template,
  values,
  onChange,
  modelOptions,
  collectionOptions,
  disabled,
  section,
}: {
  template: TemplateForUi;
  values: Record<string, unknown>;
  onChange: (key: string, value: unknown) => void;
  modelOptions: TemplateModelOptions;
  collectionOptions: TemplateCollectionOption[];
  disabled?: boolean;
  section: TemplateFormSection;
}) {
  const tp = useTranslations("McpServers.templateParameters");
  const tc = useTranslations("McpServers.config");
  const caps = template.capabilities;

  // Rerank pickers are opt-in; seed "revealed" from any that already hold a value.
  const [revealed, setRevealed] = useState<Set<string>>(() => {
    const s = new Set<string>();
    for (const k of Object.keys(values)) {
      const decl = template.parameters[k];
      if (decl?.type === "rerank_model_single" && typeof values[k] === "string" && values[k]) {
        s.add(k);
      }
    }
    return s;
  });

  if (!caps) return null;

  const copy = (key: string, decl: McpTemplateParameter) =>
    getTemplateParameterOperatorCopy(tp, template.id, key, decl);

  function labelRow(key: string, decl: McpTemplateParameter) {
    const c = copy(key, decl);
    return (
      <span className="flex items-center gap-1.5">
        <Label htmlFor={`p-${key}`}>{c.label}</Label>
        <FieldInfo ariaLabel={c.label} text={c.description} />
      </span>
    );
  }

  function renderRerank(key: string, decl: McpTemplateParameter) {
    const c = copy(key, decl);
    const value = typeof values[key] === "string" ? (values[key] as string) : "";
    const open = revealed.has(key) || value.length > 0;
    if (!open) {
      return (
        <div key={key} className="flex items-center gap-1.5">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="text-muted-foreground h-7 px-2"
            disabled={disabled}
            onClick={() => setRevealed((s) => new Set(s).add(key))}
          >
            <Plus className="size-3.5" />
            {tc("addRerank")}
          </Button>
          <FieldInfo ariaLabel={c.label} text={c.description} />
        </div>
      );
    }
    return (
      <div key={key} className="grid gap-1.5">
        {labelRow(key, decl)}
        <ModelSelect
          id={`p-${key}`}
          value={value}
          options={modelOptions.rerank}
          placeholder={tc("modelPlaceholder")}
          clearLabel={tc("modelClear")}
          onChange={(id) => {
            onChange(key, id);
            if (!id) {
              setRevealed((s) => {
                const n = new Set(s);
                n.delete(key);
                return n;
              });
            }
          }}
        />
      </div>
    );
  }

  function renderField(key: string, decl: McpTemplateParameter) {
    if (!isRenderable(decl)) return null;

    if (decl.type === "number" && decl.presets && decl.presets.length > 0) {
      const presets = decl.presets;
      const active =
        typeof values[key] === "number"
          ? (values[key] as number)
          : (decl.defaultValue ?? presets[0]);
      return (
        <div key={key} className="grid gap-1.5">
          {labelRow(key, decl)}
          <ButtonGroup>
            {presets.map((p) => (
              <Button
                key={p}
                type="button"
                size="sm"
                variant={p === active ? "default" : "outline"}
                disabled={disabled}
                onClick={() => onChange(key, p)}
              >
                {p === 0 ? tc("samplingOff") : String(p)}
              </Button>
            ))}
          </ButtonGroup>
        </div>
      );
    }

    if (decl.type === "boolean") {
      const on = decl.locked ? decl.defaultValue !== false : values[key] === true;
      return (
        <div key={key} className="flex items-start justify-between gap-3">
          {labelRow(key, decl)}
          <Switch
            id={`p-${key}`}
            checked={on}
            disabled={disabled || decl.locked}
            onCheckedChange={(c) => onChange(key, c)}
          />
        </div>
      );
    }
    if (decl.type === "rerank_model_single") return renderRerank(key, decl);

    if (
      decl.type === "completion_model_single" ||
      decl.type === "embedding_model_single" ||
      decl.type === "transcription_model_single"
    ) {
      const options =
        decl.type === "completion_model_single"
          ? modelOptions.completion
          : decl.type === "embedding_model_single"
            ? modelOptions.embedding
            : modelOptions.transcription;
      return (
        <div key={key} className="grid gap-1.5">
          {labelRow(key, decl)}
          <ModelSelect
            id={`p-${key}`}
            value={typeof values[key] === "string" ? (values[key] as string) : ""}
            options={options}
            placeholder={tc("modelPlaceholder")}
            clearLabel={decl.required ? undefined : tc("modelClear")}
            onChange={(id) => onChange(key, id)}
          />
        </div>
      );
    }
    if (decl.type === "number") {
      return (
        <div key={key} className="grid gap-1.5">
          {labelRow(key, decl)}
          <Input
            id={`p-${key}`}
            type="number"
            min={decl.min}
            max={decl.max}
            className="max-w-40"
            value={
              typeof values[key] === "number" ? (values[key] as number) : (decl.defaultValue ?? "")
            }
            disabled={disabled}
            onChange={(e) =>
              onChange(key, e.target.value === "" ? undefined : Number(e.target.value))
            }
          />
        </div>
      );
    }
    // string / secret / municipality fallback
    return (
      <div key={key} className="grid gap-1.5">
        {labelRow(key, decl)}
        <Input
          id={`p-${key}`}
          type={decl.type === "secret" ? "password" : "text"}
          value={typeof values[key] === "string" ? (values[key] as string) : ""}
          disabled={disabled}
          onChange={(e) => onChange(key, e.target.value)}
        />
      </div>
    );
  }

  function renderCollection(key: string, decl: McpTemplateParameter) {
    const multi = decl.type === "collection_list";
    const selected = new Set(
      Array.isArray(values[key])
        ? (values[key] as unknown[]).filter((s): s is string => typeof s === "string")
        : typeof values[key] === "string" && values[key]
          ? [values[key] as string]
          : [],
    );
    function toggle(slug: string, checked: boolean) {
      if (!multi) {
        onChange(key, checked ? slug : "");
        return;
      }
      const next = new Set(selected);
      if (checked) next.add(slug);
      else next.delete(slug);
      onChange(key, [...next]);
    }
    return (
      <div key={key} className="grid gap-1.5">
        {labelRow(key, decl)}
        <div className="border-input grid max-h-44 gap-1.5 overflow-y-auto rounded-md border p-2">
          {collectionOptions.length === 0 ? (
            <p className="text-muted-foreground text-[12px]">{tc("noCollections")}</p>
          ) : (
            collectionOptions.map((col) => (
              <label key={col.slug} className="flex items-center gap-2 text-[13px]">
                <Checkbox
                  checked={selected.has(col.slug)}
                  disabled={disabled}
                  onCheckedChange={(checked) => toggle(col.slug, checked === true)}
                />
                <span className="truncate">{col.name}</span>
                <span className="text-muted-foreground font-mono text-[11px]">{col.slug}</span>
              </label>
            ))
          )}
        </div>
      </div>
    );
  }

  function toggleHeader(flagKey: string, flagDecl: McpTemplateParameter, on: boolean) {
    const c = copy(flagKey, flagDecl);
    const locked = flagDecl.type === "boolean" && flagDecl.locked === true;
    return (
      <div className="flex items-start justify-between gap-3">
        <span className="flex items-center gap-1.5">
          <Label htmlFor={`p-${flagKey}`}>{c.label}</Label>
          <FieldInfo ariaLabel={c.label} text={c.description} />
        </span>
        <Switch
          id={`p-${flagKey}`}
          checked={on}
          disabled={disabled || locked}
          onCheckedChange={(v) => onChange(flagKey, v)}
        />
      </div>
    );
  }

  // A capability toggle "has config" when at least one dependent renders.
  const hasConfig = (deps: ParamEntry[]) => deps.some(([, d]) => isRenderable(d));
  const configToggles = caps.toggles.filter((tg) => hasConfig(tg.dependents));
  const simpleToggles = caps.toggles.filter((tg) => !hasConfig(tg.dependents));

  const showCollections = section === "collections" || section === "all";
  const showConfig = section === "config" || section === "all";

  return (
    <div className="grid gap-5">
      {showCollections ? caps.dataSourceParams.map(([k, d]) => renderCollection(k, d)) : null}

      {showConfig && caps.toggles.length > 0 ? (
        <div className="grid gap-4">
          <SectionLabel>{tc("toolsHeading")}</SectionLabel>
          {configToggles.map((tg) => {
            const on = values[tg.flagKey] === true;
            return (
              <div key={tg.flagKey} className="grid gap-2">
                {toggleHeader(tg.flagKey, tg.flagDecl, on)}
                {on ? (
                  <div className="border-border/60 grid gap-4 border-l-2 pl-4">
                    {tg.dependents.map(([k, d]) => renderField(k, d))}
                  </div>
                ) : null}
              </div>
            );
          })}
          {simpleToggles.length > 0 ? (
            <div className="grid gap-2 sm:grid-cols-2">
              {simpleToggles.map((tg) => (
                <div key={tg.flagKey}>
                  {toggleHeader(tg.flagKey, tg.flagDecl, values[tg.flagKey] === true)}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      ) : null}

      {showConfig && caps.coreSettings.length > 0 ? (
        <div className="grid gap-4">
          <SectionLabel>{tc("advancedHeading")}</SectionLabel>
          {caps.coreSettings.map(([k, d]) => renderField(k, d))}
        </div>
      ) : null}
    </div>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-muted-foreground text-[10px] font-medium tracking-wider uppercase">
      {children}
    </div>
  );
}

"use client";

/**
 * Generic editor for an MCP template's parameters — the one form behind both
 * "create endpoint" (the wizard) and "edit endpoint" (the detail-page card).
 *
 * Layout is driven by `template.capabilities` (serialized server-side) and
 * rendered as settings-style rows: the data source (kunskapsytor) picker, a
 * VERKTYG section of grouped tool rows — always-on core tools as locked
 * "Alltid på" rows, then one switch row per toggle with its localized tool
 * title, mono wire-name badge(s), visible description, and an inline config
 * footer when enabled — and an AVANCERAT section of the same row style for
 * core settings. Grouping comes from `tool-groups.ts` (pure display metadata);
 * group headers are skipped when everything lands in one group. Required-model
 * enforcement is left to the server action's validation (the caller surfaces
 * the error).
 */
import { Fragment, useState } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemSeparator,
  ItemTitle,
} from "@/components/ui/item";
import { ModelSelect } from "./model-select";
import { getTemplateParameterOperatorCopy } from "./template-operator-copy";
import { CollectionsField, type TemplateCollectionOption } from "./collections-field";
import { ParamControl, ParamField, isRenderable, type TemplateModelOptions } from "./param-field";
import { CoreToolRow, ToolToggleRow } from "./tool-row";
import { TOOL_GROUP_IDS, groupIdForKind, toggleGroupId, toggleRowTitle } from "./tool-groups";
import type { TemplateForUi, TemplateToggleForUi } from "@/app/actions/mcp-templates";
import type { McpTemplateParameter } from "@/lib/mcp/templates";

export type { TemplateCollectionOption } from "./collections-field";
export type { TemplateModelOptions } from "./param-field";

export type TemplateFormSection = "collections" | "config" | "all";

function isToggleOn(tg: TemplateToggleForUi, values: Record<string, unknown>): boolean {
  if (tg.locked) return tg.flagDecl.type === "boolean" && tg.flagDecl.defaultValue !== false;
  return values[tg.flagKey] === true;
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

  function setRevealedFor(key: string, open: boolean) {
    setRevealed((s) => {
      const n = new Set(s);
      if (open) n.add(key);
      else n.delete(key);
      return n;
    });
  }

  const copy = (key: string, decl: McpTemplateParameter) =>
    getTemplateParameterOperatorCopy(tp, template.id, key, decl);

  function renderToggleRow(tg: TemplateToggleForUi) {
    const flagCopy = copy(tg.flagKey, tg.flagDecl);
    const on = isToggleOn(tg, values);
    const renderableDeps = tg.dependents.filter(([, d]) => isRenderable(d));
    return (
      <ToolToggleRow
        key={tg.flagKey}
        id={`p-${tg.flagKey}`}
        title={toggleRowTitle(tg, flagCopy.label)}
        description={flagCopy.description}
        wireNames={tg.tools.map((tool) => tool.name)}
        checked={on}
        locked={tg.locked}
        disabled={disabled}
        onCheckedChange={(v) => onChange(tg.flagKey, v)}
        alwaysOnLabel={tc("alwaysOn")}
      >
        {on && renderableDeps.length > 0
          ? renderableDeps.map(([k, d]) => (
              <ParamField
                key={k}
                templateId={template.id}
                paramKey={k}
                decl={d}
                value={values[k]}
                onChange={(v) => onChange(k, v)}
                modelOptions={modelOptions}
                disabled={disabled}
                rerankRevealed={revealed.has(k)}
                onRerankRevealedChange={(open) => setRevealedFor(k, open)}
              />
            ))
          : null}
      </ToolToggleRow>
    );
  }

  // Group the tool rows (core first, then toggles, both in declaration order).
  // Headers are skipped when everything lands in a single group so small
  // templates stay a flat list.
  const toolGroups = TOOL_GROUP_IDS.map((groupId) => ({
    groupId,
    coreTools: caps.coreTools.filter((tool) => groupIdForKind(tool.kind) === groupId),
    toggles: caps.toggles.filter((tg) => toggleGroupId(tg) === groupId),
  })).filter((g) => g.coreTools.length > 0 || g.toggles.length > 0);
  const showGroupHeaders = toolGroups.length > 1;
  const enabledCount = caps.toggles.filter((tg) => isToggleOn(tg, values)).length;

  const advancedSettings = caps.coreSettings.filter(([, d]) => isRenderable(d));

  const showCollections = section === "collections" || section === "all";
  const showConfig = section === "config" || section === "all";

  return (
    <div className="grid gap-6">
      {showCollections
        ? caps.dataSourceParams.map(([k, d]) => (
            <CollectionsField
              key={k}
              templateId={template.id}
              paramKey={k}
              decl={d}
              value={values[k]}
              onChange={(v) => onChange(k, v)}
              options={collectionOptions}
              disabled={disabled}
            />
          ))
        : null}

      {showConfig && (caps.toggles.length > 0 || caps.coreTools.length > 0) ? (
        <div className="grid gap-3">
          <div className="flex items-baseline justify-between gap-2">
            <SectionLabel>{tc("toolsHeading")}</SectionLabel>
            {caps.toggles.length > 0 ? (
              <span className="text-muted-foreground text-[11px] tabular-nums">
                {tc("toolsEnabledCount", { enabled: enabledCount, total: caps.toggles.length })}
              </span>
            ) : null}
          </div>
          {toolGroups.map((group) => (
            <div key={group.groupId} className="grid gap-1.5">
              {showGroupHeaders ? (
                <div className="text-muted-foreground text-[11px] font-medium">
                  {tc(`toolGroups.${group.groupId}`)}
                </div>
              ) : null}
              <RowGroupContainer>
                {[
                  ...group.coreTools.map((tool) => (
                    <CoreToolRow
                      key={tool.name}
                      title={tool.title}
                      wireName={tool.name}
                      alwaysOnLabel={tc("alwaysOn")}
                    />
                  )),
                  ...group.toggles.map((tg) => renderToggleRow(tg)),
                ]}
              </RowGroupContainer>
            </div>
          ))}
        </div>
      ) : null}

      {showConfig && advancedSettings.length > 0 ? (
        <div className="grid gap-3">
          <SectionLabel>{tc("advancedHeading")}</SectionLabel>
          <RowGroupContainer>
            {advancedSettings.map(([k, d]) => (
              <AdvancedSettingRow
                key={k}
                templateId={template.id}
                paramKey={k}
                decl={d}
                value={values[k]}
                onChange={(v) => onChange(k, v)}
                modelOptions={modelOptions}
                disabled={disabled}
                revealed={revealed.has(k)}
                onRevealedChange={(open) => setRevealedFor(k, open)}
              />
            ))}
          </RowGroupContainer>
        </div>
      ) : null}
    </div>
  );
}

/** One bordered container holding separator-divided settings rows. */
function RowGroupContainer({ children }: { children: React.ReactNode[] }) {
  return (
    <div className="ring-foreground/10 rounded-xl ring-1">
      {children.map((row, i) => (
        <Fragment key={i}>
          {i > 0 ? <ItemSeparator className="my-0" /> : null}
          {row}
        </Fragment>
      ))}
    </div>
  );
}

/**
 * A core setting rendered in the same row style as the tool list: title +
 * visible description, with the control in the actions slot for compact types
 * (switch, presets) and stacked full-width for the rest. Rerank pickers keep
 * their opt-in reveal: a ghost "+ Lägg till rerank" action until opened.
 */
function AdvancedSettingRow({
  templateId,
  paramKey,
  decl,
  value,
  onChange,
  modelOptions,
  disabled,
  revealed,
  onRevealedChange,
}: {
  templateId: string;
  paramKey: string;
  decl: McpTemplateParameter;
  value: unknown;
  onChange: (value: unknown) => void;
  modelOptions: TemplateModelOptions;
  disabled?: boolean;
  revealed: boolean;
  onRevealedChange: (open: boolean) => void;
}) {
  const tp = useTranslations("McpServers.templateParameters");
  const tc = useTranslations("McpServers.config");
  const copy = getTemplateParameterOperatorCopy(tp, templateId, paramKey, decl);

  if (decl.type === "rerank_model_single") {
    const strValue = typeof value === "string" ? value : "";
    const open = revealed || strValue.length > 0;
    return (
      <Item size="sm">
        <ItemContent>
          <ItemTitle>
            <Label htmlFor={open ? `p-${paramKey}` : undefined}>{copy.label}</Label>
          </ItemTitle>
          {copy.description ? (
            <ItemDescription className="text-[12px]">{copy.description}</ItemDescription>
          ) : null}
          {open ? (
            <div className="pt-1">
              <ModelSelect
                id={`p-${paramKey}`}
                value={strValue}
                options={modelOptions.rerank}
                placeholder={tc("modelPlaceholder")}
                clearLabel={tc("modelClear")}
                onChange={(id) => {
                  onChange(id || undefined);
                  if (!id) onRevealedChange(false);
                }}
              />
            </div>
          ) : null}
        </ItemContent>
        {!open ? (
          <ItemActions className="self-start pt-0.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground h-7 px-2"
              disabled={disabled}
              onClick={() => onRevealedChange(true)}
            >
              <Plus className="size-3.5" />
              {tc("addRerank")}
            </Button>
          </ItemActions>
        ) : null}
      </Item>
    );
  }

  const inActions =
    decl.type === "boolean" ||
    (decl.type === "number" && decl.presets !== undefined && decl.presets.length > 0);
  const control = (
    <ParamControl
      paramKey={paramKey}
      decl={decl}
      value={value}
      onChange={onChange}
      modelOptions={modelOptions}
      disabled={disabled}
    />
  );
  return (
    <Item size="sm">
      <ItemContent>
        <ItemTitle>
          <Label htmlFor={`p-${paramKey}`} className="cursor-pointer">
            {copy.label}
          </Label>
        </ItemTitle>
        {copy.description ? (
          <ItemDescription className="text-[12px]">{copy.description}</ItemDescription>
        ) : null}
        {!inActions ? <div className="pt-1">{control}</div> : null}
      </ItemContent>
      {inActions ? <ItemActions className="self-start pt-0.5">{control}</ItemActions> : null}
    </Item>
  );
}

function SectionLabel({ children }: { children: React.ReactNode }) {
  return (
    <div className="text-muted-foreground text-[10px] font-medium tracking-wider uppercase">
      {children}
    </div>
  );
}

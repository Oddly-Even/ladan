"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import type { TemplateCapabilitiesForUi, TemplateToggleForUi } from "@/app/actions/mcp-templates";
import type { McpTemplateParameter } from "@/lib/mcp/templates";
import type { CapabilityToolView } from "@/lib/mcp/templates/tool-view";
import {
  ParamField,
  visibleParameterEntries,
  type CollectionOption,
  type CompletionModelOption,
  type EmbeddingModelOption,
} from "../../_components/param-fields";
import { withTemplateParameterOperatorCopy } from "../../_components/template-operator-copy";
import { CapabilityCardShell } from "./tool-capability-card";

type FieldProps = {
  templateId: string;
  values: Record<string, unknown>;
  onParamChange: (key: string, value: unknown) => void;
  collections: CollectionOption[];
  embeddingModels: EmbeddingModelOption[];
  completionModels: CompletionModelOption[];
};

/**
 * Create-wizard counterpart of `ToolCapabilityList`: the same per-tool card
 * surface (switch + tool title + wire name), driven by the wizard's local form
 * `values` + `onParamChange` instead of a save action. A tool's settings live
 * in the chevron-expanded section (a popover would fight the modal's focus
 * trap); switching a tool on auto-expands it. No Test / description actions —
 * the server doesn't exist yet.
 */
export function ToolCapabilityFormList({
  capabilities,
  ...fieldProps
}: FieldProps & { capabilities: TemplateCapabilitiesForUi }) {
  const t = useTranslations("McpServers.toolSurface");
  const core = capabilities.coreTools[0];

  return (
    <div className="grid gap-2">
      {core ? (
        <CapabilityCardShell
          title={core.title}
          kindLabel={core.kind}
          dim={false}
          subtitle={<WireName>{core.name}</WireName>}
          control={<AlwaysOnBadge label={t("alwaysOn")} />}
          spec={
            capabilities.coreSettings.length > 0 ? (
              <ExpandedSection>
                <InlineFields fields={capabilities.coreSettings} {...fieldProps} />
              </ExpandedSection>
            ) : undefined
          }
        />
      ) : null}

      {capabilities.toggles.map((toggle) => (
        <ToggleFormCard key={toggle.flagKey} toggle={toggle} {...fieldProps} />
      ))}
    </div>
  );
}

function ToggleFormCard({ toggle, ...fieldProps }: FieldProps & { toggle: TemplateToggleForUi }) {
  const t = useTranslations("McpServers.toolSurface");
  const tParam = useTranslations("McpServers.templateParameters");
  const [expanded, setExpanded] = useState(false);

  const grouped = toggle.tools.length > 1;
  const primary = toggle.tools[0];
  if (!primary) return null;
  const flagCopy = withTemplateParameterOperatorCopy(
    tParam,
    fieldProps.templateId,
    toggle.flagKey,
    toggle.flagDecl,
  );
  const title = grouped ? flagCopy.label : primary.title;
  const enabled = toggle.locked || fieldProps.values[toggle.flagKey] === true;
  const visibleDeps = visibleParameterEntries(toggle.dependents, fieldProps.values);
  const hasDetails = grouped || visibleDeps.length > 0;

  function onToggle(next: boolean) {
    fieldProps.onParamChange(toggle.flagKey, next);
    // Reveal the model picker(s) immediately when enabling a tool that needs one.
    if (next && visibleDeps.length > 0) setExpanded(true);
  }

  return (
    <CapabilityCardShell
      title={title}
      kindLabel={grouped ? t("toolCount", { count: toggle.tools.length }) : primary.kind}
      dim={!enabled}
      subtitle={
        <WireName>
          {grouped ? toggle.tools.map((tool) => tool.name).join(", ") : primary.name}
        </WireName>
      }
      control={
        toggle.locked ? (
          <AlwaysOnBadge label={t("alwaysOn")} />
        ) : (
          <Switch
            checked={enabled}
            onCheckedChange={onToggle}
            aria-label={t("toggleAria", { tool: title })}
          />
        )
      }
      spec={
        hasDetails ? (
          <ExpandedSection>
            {grouped ? <GroupedNames tools={toggle.tools} /> : null}
            {visibleDeps.length > 0 ? <InlineFields fields={visibleDeps} {...fieldProps} /> : null}
          </ExpandedSection>
        ) : undefined
      }
      specOpen={expanded}
      onSpecOpenChange={setExpanded}
    />
  );
}

/** The chevron-revealed area: a divider + consistent padding for any tool. */
function ExpandedSection({ children }: { children: React.ReactNode }) {
  return <div className="border-border grid gap-3 border-t px-3 py-3">{children}</div>;
}

/** Inline settings: each field written straight to the wizard's form state. */
function InlineFields({
  fields,
  templateId,
  values,
  onParamChange,
  collections,
  embeddingModels,
  completionModels,
}: FieldProps & { fields: [string, McpTemplateParameter][] }) {
  return (
    <div className="grid gap-4">
      {fields.map(([key, decl]) => (
        <ParamField
          key={key}
          templateId={templateId}
          paramKey={key}
          decl={decl}
          value={values[key]}
          collections={collections}
          embeddingModels={embeddingModels}
          completionModels={completionModels}
          onChange={(v) => onParamChange(key, v)}
        />
      ))}
    </div>
  );
}

/** The wire tools a grouped flag (e.g. file upload) exposes — laid out inline. */
function GroupedNames({ tools }: { tools: CapabilityToolView[] }) {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {tools.map((tool) => (
        <code key={tool.name} className="text-muted-foreground font-mono text-[11px]">
          {tool.name}
        </code>
      ))}
    </div>
  );
}

function WireName({ children }: { children: React.ReactNode }) {
  return <code className="text-muted-foreground truncate font-mono text-[11px]">{children}</code>;
}

function AlwaysOnBadge({ label }: { label: string }) {
  return (
    <Badge variant="success" className="gap-1.5 font-medium">
      <span className="bg-success size-1.5 rounded-full" />
      {label}
    </Badge>
  );
}

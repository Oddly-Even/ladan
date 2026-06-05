"use client";

import { useState, useTransition } from "react";
import { ChevronDown, Settings2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";

import { useRouter } from "@/i18n/navigation";
import { cn } from "@/lib/utils";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import type { McpTemplateParameter } from "@/lib/mcp/templates";
import { type CapabilityToolView } from "@/lib/mcp/templates/tool-view";
import { updateServerParametersAction } from "@/app/actions/mcp-templates";
import { TestToolButton } from "@/app/[locale]/(app)/_components/test-tool-button";
import {
  ParamField,
  visibleParameterEntries,
  type CollectionOption,
  type CompletionModelOption,
  type EmbeddingModelOption,
} from "../../_components/param-fields";
import { withTemplateParameterOperatorCopy } from "../../_components/template-operator-copy";
import { ToolSpecBody } from "./tool-spec-disclosure";
import { TemplateToolDescriptionActions } from "./template-tool-description-actions";
import { ToolFlowTrigger } from "./tool-flow-provider";

export type { CapabilityToolView };

type ParamEntry = [string, McpTemplateParameter];

export type CoreCapabilityView = {
  tools: CapabilityToolView[];
  /** Top-level settings tied to the core tool (e.g. result_ui, rerank_model_id). */
  settings: ParamEntry[];
};

export type ToggleCapabilityView = {
  flagKey: string;
  flagDecl: McpTemplateParameter;
  tools: CapabilityToolView[];
  dependents: ParamEntry[];
  requiredToEnableKeys: string[];
  enabled: boolean;
  requiresConfig: boolean;
};

type SharedProps = {
  serverSlug: string;
  templateId: string;
  parameterValues: Record<string, unknown>;
  collections: CollectionOption[];
  embeddingModels: EmbeddingModelOption[];
  completionModels: CompletionModelOption[];
  /**
   * Deployment-wide model defaults. Pre-seed a blank required `completion` /
   * `transcription` model param when a tool is enabled, so the operator can
   * accept the configured default without re-picking it (mirrors the create
   * wizard's overlay and the server-side `fillModelDefaults`). Rerank is
   * intentionally excluded — blank means "plain dense ranking".
   */
  defaultCompletionModelId?: string;
  defaultTranscriptionModelId?: string;
};

function nonEmpty(value: unknown): boolean {
  return typeof value === "string" ? value.trim().length > 0 : value != null;
}

export function ToolCapabilityList({
  core,
  toggles,
  ...shared
}: SharedProps & {
  core: CoreCapabilityView;
  toggles: ToggleCapabilityView[];
}) {
  return (
    <div className="grid gap-2">
      <CoreCapabilityCard core={core} {...shared} />
      {toggles.map((capability) => (
        <ToggleCapabilityCard key={capability.flagKey} capability={capability} {...shared} />
      ))}
    </div>
  );
}

/**
 * A card whose chrome (title, wire name, kind badge, header actions, and an
 * optional spec/settings disclosure) is shared by the always-on core card and
 * the toggleable cards — on the detail page (settings in a gear popover, saved
 * per-card) AND the create wizard (settings inline via `body`, written to form
 * state). The two differ only in their header control (an "always on" badge vs.
 * a Switch) and how/where settings are edited.
 */
export function CapabilityCardShell({
  title,
  subtitle,
  kindLabel,
  dim,
  control,
  headerActions,
  settingsForm,
  settingsOpen,
  onSettingsOpenChange,
  spec,
  specOpen: controlledSpecOpen,
  onSpecOpenChange,
}: {
  title: string;
  subtitle: React.ReactNode;
  kindLabel: string;
  dim: boolean;
  control: React.ReactNode;
  headerActions?: React.ReactNode;
  /**
   * Settings editor. Rendered in a popover anchored to a gear button (so it
   * never shares the chevron's vertical space). Omit when the tool has no
   * settings. Used by the detail page; the wizard puts its inline settings in
   * `spec` (the chevron) instead.
   */
  settingsForm?: React.ReactNode;
  settingsOpen?: boolean;
  onSettingsOpenChange?: (open: boolean) => void;
  /** Content shown when the chevron is open — read-only spec (detail page) or
   * the inline settings form (wizard). */
  spec?: React.ReactNode;
  /** Controlled chevron state; falls back to internal state when omitted. */
  specOpen?: boolean;
  onSpecOpenChange?: (open: boolean) => void;
}) {
  const t = useTranslations("McpServers.toolSpec");
  const tSurface = useTranslations("McpServers.toolSurface");
  const [internalSpecOpen, setInternalSpecOpen] = useState(false);
  const specOpen = controlledSpecOpen ?? internalSpecOpen;
  const setSpecOpen = (open: boolean) =>
    onSpecOpenChange ? onSpecOpenChange(open) : setInternalSpecOpen(open);
  return (
    <Card className={cn("gap-0 overflow-hidden p-0", dim && "opacity-65")}>
      <div className="flex items-center justify-between gap-3 px-3 py-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-[13px] font-medium tracking-[-0.01em]">{title}</span>
          <div className="flex min-w-0 items-center gap-2">
            {subtitle}
            <Badge variant="outline" className="font-mono text-[10px]">
              {kindLabel}
            </Badge>
          </div>
        </div>
        <div className="flex items-center gap-1">
          {headerActions}
          {settingsForm ? (
            <Popover open={settingsOpen} onOpenChange={onSettingsOpenChange}>
              <PopoverTrigger
                render={
                  <Button
                    type="button"
                    size="icon-sm"
                    variant="ghost"
                    aria-label={tSurface("editSettings")}
                    title={tSurface("editSettings")}
                  >
                    <Settings2 />
                  </Button>
                }
              />
              <PopoverContent align="end" className="w-80">
                {settingsForm}
              </PopoverContent>
            </Popover>
          ) : null}
          {control}
          {spec ? (
            <button
              type="button"
              onClick={() => setSpecOpen(!specOpen)}
              aria-label={t("showSpec")}
              aria-expanded={specOpen}
              className={cn(
                "text-muted-foreground hover:text-foreground inline-flex size-7 items-center justify-center rounded-md transition-colors",
                specOpen && "[&>svg]:rotate-180",
              )}
            >
              <ChevronDown className="size-4 transition-transform" />
            </button>
          ) : null}
        </div>
      </div>
      {spec && specOpen ? spec : null}
    </Card>
  );
}

/**
 * Inline settings form: renders the given fields as `ParamField`s over a local
 * draft and commits the draft (merged into the full parameter set, plus an
 * optional flag flip) in one save. Save is blocked until every *visible*
 * required key has a value.
 */
function SettingsForm({
  serverSlug,
  templateId,
  parameterValues,
  fields,
  requiredKeys,
  flagKey,
  collections,
  embeddingModels,
  completionModels,
  defaultCompletionModelId,
  defaultTranscriptionModelId,
  onCancel,
  onSaved,
}: SharedProps & {
  fields: ParamEntry[];
  requiredKeys: string[];
  /** When set, the save also flips this boolean flag on. */
  flagKey?: string;
  onCancel: () => void;
  onSaved: () => void;
}) {
  const tCommon = useTranslations("Common");
  const tSurface = useTranslations("McpServers.toolSurface");
  const router = useRouter();
  const [isSaving, startSaving] = useTransition();
  const visible = visibleParameterEntries(fields, parameterValues);
  // Overlay deployment-default model ids onto blank required model params so
  // enabling a tool (e.g. deep_retrieve → judge model) doesn't force a re-pick
  // when a default is configured. Operator picks win; rerank is excluded.
  const [draft, setDraft] = useState<Record<string, unknown>>(() =>
    Object.fromEntries(
      visible.map(([k, decl]) => {
        const current = parameterValues[k];
        if (!nonEmpty(current)) {
          if (decl.type === "completion_model_single" && defaultCompletionModelId)
            return [k, defaultCompletionModelId];
          if (decl.type === "transcription_model_single" && defaultTranscriptionModelId)
            return [k, defaultTranscriptionModelId];
        }
        return [k, current];
      }),
    ),
  );

  const visibleKeys = new Set(visible.map(([k]) => k));
  const requiredUnmet = requiredKeys.some((k) => visibleKeys.has(k) && !nonEmpty(draft[k]));

  function save() {
    const next: Record<string, unknown> = { ...parameterValues, ...draft };
    if (flagKey) next[flagKey] = true;
    startSaving(async () => {
      try {
        await updateServerParametersAction(serverSlug, { parameterValues: next });
        toast.success(tSurface("savedToast"));
        router.refresh();
        onSaved();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : tSurface("updateFailedToast"));
      }
    });
  }

  return (
    <div className="grid gap-4">
      {visible.map(([key, decl]) => (
        <ParamField
          key={key}
          templateId={templateId}
          paramKey={key}
          decl={decl}
          value={draft[key]}
          collections={collections}
          embeddingModels={embeddingModels}
          completionModels={completionModels}
          onChange={(v) => setDraft((prev) => ({ ...prev, [key]: v }))}
        />
      ))}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={isSaving}>
          {tCommon("cancel")}
        </Button>
        <Button type="button" size="sm" onClick={save} disabled={isSaving || requiredUnmet}>
          {isSaving ? tCommon("saving") : tCommon("save")}
        </Button>
      </div>
    </div>
  );
}

function CoreCapabilityCard({ core, ...shared }: SharedProps & { core: CoreCapabilityView }) {
  const t = useTranslations("McpServers.toolSurface");
  const [settingsOpen, setSettingsOpen] = useState(false);
  // The core is a single always-on tool (search_knowledge); render the first.
  const tool = core.tools[0];
  if (!tool) return null;
  const hasSettings = core.settings.length > 0;

  return (
    <CapabilityCardShell
      title={tool.title}
      kindLabel={tool.kind}
      dim={false}
      subtitle={
        <code className="text-muted-foreground truncate font-mono text-[11px]">{tool.name}</code>
      }
      control={
        <Badge variant="success" className="gap-1.5 font-medium">
          <span className="bg-success size-1.5 rounded-full" />
          {t("alwaysOn")}
        </Badge>
      }
      headerActions={
        <>
          <ToolFlowTrigger name={tool.name} />
          <TestToolButton
            serverSlug={shared.serverSlug}
            toolName={tool.name}
            toolKind={tool.kind}
            description={tool.description}
          />
          <TemplateToolDescriptionActions
            serverSlug={shared.serverSlug}
            toolName={tool.name}
            currentDescription={tool.description}
            defaultDescription={tool.defaultDescription}
            hasOverride={tool.hasDescriptionOverride}
            policy={tool.descriptionPolicy}
          />
        </>
      }
      settingsOpen={settingsOpen}
      onSettingsOpenChange={setSettingsOpen}
      settingsForm={
        hasSettings ? (
          <SettingsForm
            {...shared}
            fields={core.settings}
            requiredKeys={[]}
            onCancel={() => setSettingsOpen(false)}
            onSaved={() => setSettingsOpen(false)}
          />
        ) : null
      }
      spec={<ToolSpecBody tool={tool} />}
    />
  );
}

function ToggleCapabilityCard({
  capability,
  ...shared
}: SharedProps & { capability: ToggleCapabilityView }) {
  const t = useTranslations("McpServers.toolSurface");
  const tParam = useTranslations("McpServers.templateParameters");
  const router = useRouter();
  const [isSaving, startSaving] = useTransition();
  const [settingsOpen, setSettingsOpen] = useState(false);
  // True only while the popover was opened BY the switch to collect the model
  // for a fresh enable — so the switch reads "on" (intent) during that flow.
  // Opening the popover via the gear leaves this false: you can configure a
  // tool without turning it on.
  const [pendingEnable, setPendingEnable] = useState(false);

  const grouped = capability.tools.length > 1;
  const primary = capability.tools[0];
  // A toggle always exposes ≥1 tool by construction; satisfy the indexed-access
  // check and bail defensively if a future template ever yields none.
  if (!primary) return null;
  const flagCopy = withTemplateParameterOperatorCopy(
    tParam,
    shared.templateId,
    capability.flagKey,
    capability.flagDecl,
  );
  const title = grouped ? flagCopy.label : primary.title;
  // A locked flag (e.g. a template where file upload is always on) can't be
  // switched off — it presents like the core tool, always enabled.
  const locked = capability.flagDecl.type === "boolean" && capability.flagDecl.locked === true;
  const enabled = locked || capability.enabled;
  // While configuring a fresh enable (via the switch), show the switch on to
  // reflect intent. Opening settings via the gear does not flip it.
  const switchOn = enabled || pendingEnable;

  const visibleDeps = visibleParameterEntries(capability.dependents, shared.parameterValues);
  const visibleDepKeys = new Set(visibleDeps.map(([k]) => k));

  function closeSettings() {
    setSettingsOpen(false);
    setPendingEnable(false);
  }

  // User-driven open (gear) / close (outside click, escape). A gear-open must
  // never imply enabling, so it leaves `pendingEnable` untouched (false).
  function handleSettingsOpenChange(open: boolean) {
    setSettingsOpen(open);
    if (!open) setPendingEnable(false);
  }

  function commitFlag(next: boolean) {
    const values = { ...shared.parameterValues, [capability.flagKey]: next };
    startSaving(async () => {
      try {
        await updateServerParametersAction(shared.serverSlug, { parameterValues: values });
        toast.success(
          next ? t("enabledToast", { tool: title }) : t("disabledToast", { tool: title }),
        );
        router.refresh();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : t("updateFailedToast"));
      }
    });
  }

  function onToggle(next: boolean) {
    if (!next) {
      closeSettings();
      commitFlag(false);
      return;
    }
    if (!capability.requiresConfig) {
      commitFlag(true);
      return;
    }
    // Already has every required (visible) value from a prior config → just flip
    // it back on; otherwise open the settings popover to collect the model(s),
    // marking the switch's intent so it reads on while configuring.
    const satisfied = capability.requiredToEnableKeys.every(
      (k) => !visibleDepKeys.has(k) || nonEmpty(shared.parameterValues[k]),
    );
    if (satisfied) {
      commitFlag(true);
      return;
    }
    setPendingEnable(true);
    setSettingsOpen(true);
  }

  const subtitle = grouped ? (
    <code className="text-muted-foreground truncate font-mono text-[11px]">
      {capability.tools.map((tool) => tool.name).join(", ")}
    </code>
  ) : (
    <code className="text-muted-foreground truncate font-mono text-[11px]">{primary.name}</code>
  );

  return (
    <CapabilityCardShell
      title={title}
      kindLabel={grouped ? t("toolCount", { count: capability.tools.length }) : primary.kind}
      dim={!switchOn}
      subtitle={subtitle}
      control={
        locked ? (
          <Badge variant="success" className="gap-1.5 font-medium">
            <span className="bg-success size-1.5 rounded-full" />
            {t("alwaysOn")}
          </Badge>
        ) : (
          <Switch
            checked={switchOn}
            disabled={isSaving}
            onCheckedChange={onToggle}
            aria-label={t("toggleAria", { tool: title })}
          />
        )
      }
      headerActions={
        <>
          {!grouped ? <ToolFlowTrigger name={primary.name} /> : null}
          {enabled && !grouped ? (
            <TestToolButton
              serverSlug={shared.serverSlug}
              toolName={primary.name}
              toolKind={primary.kind}
              description={primary.description}
            />
          ) : null}
          {enabled && !grouped ? (
            <TemplateToolDescriptionActions
              serverSlug={shared.serverSlug}
              toolName={primary.name}
              currentDescription={primary.description}
              defaultDescription={primary.defaultDescription}
              hasOverride={primary.hasDescriptionOverride}
              policy={primary.descriptionPolicy}
            />
          ) : null}
        </>
      }
      settingsOpen={settingsOpen}
      onSettingsOpenChange={handleSettingsOpenChange}
      settingsForm={
        visibleDeps.length > 0 ? (
          <SettingsForm
            {...shared}
            fields={capability.dependents}
            requiredKeys={capability.requiredToEnableKeys}
            flagKey={capability.flagKey}
            onCancel={closeSettings}
            onSaved={closeSettings}
          />
        ) : null
      }
      spec={
        grouped ? (
          <GroupedToolList
            tools={capability.tools}
            enabled={enabled}
            serverSlug={shared.serverSlug}
          />
        ) : (
          <ToolSpecBody tool={primary} />
        )
      }
    />
  );
}

/**
 * The expanded body of a grouped card (e.g. file upload's five tools): one row
 * per wire tool, each with a Test button + description editor when the group is
 * enabled. Keeps per-tool affordances without giving each its own switch.
 */
function GroupedToolList({
  tools,
  enabled,
  serverSlug,
}: {
  tools: CapabilityToolView[];
  enabled: boolean;
  serverSlug: string;
}) {
  return (
    <div className="border-border grid gap-2 border-t px-3 py-3">
      {tools.map((tool) => (
        <div key={tool.name} className="flex items-center justify-between gap-2">
          <code className="text-muted-foreground truncate font-mono text-[11px]">{tool.name}</code>
          <div className="flex items-center gap-1">
            <ToolFlowTrigger name={tool.name} />
            {enabled ? (
              <>
                <TestToolButton
                  serverSlug={serverSlug}
                  toolName={tool.name}
                  toolKind={tool.kind}
                  description={tool.description}
                />
                <TemplateToolDescriptionActions
                  serverSlug={serverSlug}
                  toolName={tool.name}
                  currentDescription={tool.description}
                  defaultDescription={tool.defaultDescription}
                  hasOverride={tool.hasDescriptionOverride}
                  policy={tool.descriptionPolicy}
                />
              </>
            ) : null}
          </div>
        </div>
      ))}
    </div>
  );
}

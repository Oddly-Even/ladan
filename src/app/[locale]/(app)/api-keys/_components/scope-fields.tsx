"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@/components/ui/button";

import { Checkbox } from "@/components/ui/checkbox";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupCard } from "@/components/ui/radio-group";
import {
  CAPABILITIES,
  CAPABILITY_REQUIRES,
  isExplicitOnlyCapability,
  pruneUnsatisfiedCapabilities,
  type Capability,
} from "@/lib/mcp/tools/capabilities";
import type { ApiKeySurface } from "@/lib/auth/surfaces";
import { SelectableList, type SelectableItem } from "@/components/ui/selectable-list";
import {
  ModelSelect,
  type ModelSelectOption,
} from "@/app/[locale]/(app)/mcp-servers/_components/model-select";

export type CollectionOption = { id: string; slug: string; name: string };

export type ToolExposure = "flat" | "discovery" | "code";

/**
 * Where the grant's bearer is valid. MCP + REST combine freely; provisioning
 * is exclusive (a provisioning credential must not double as anything else),
 * mirroring the server-side `assertValidSurfaces`. The internal `chat` surface
 * is never offered here.
 */
export function SurfacesField({
  surfaces,
  onChange,
}: {
  surfaces: Set<ApiKeySurface>;
  onChange: (next: Set<ApiKeySurface>) => void;
}) {
  const t = useTranslations("ApiKeys.scope");
  const isProvisioning = surfaces.has("provisioning");

  function toggle(surface: ApiKeySurface) {
    const next = new Set(surfaces);
    if (surface === "provisioning") {
      next.clear();
      if (isProvisioning) {
        // Leaving provisioning mode falls back to the default pair.
        next.add("mcp");
        next.add("rest");
      } else {
        next.add("provisioning");
      }
    } else {
      next.delete("provisioning");
      if (next.has(surface)) next.delete(surface);
      else next.add(surface);
    }
    onChange(next);
  }

  return (
    <div className="grid gap-2">
      <Label>{t("surfacesLabel")}</Label>
      <p className="text-muted-foreground text-[11px]">{t("surfacesHint")}</p>
      {(["mcp", "rest"] as const).map((surface) => (
        <label key={surface} className="flex items-start gap-2 text-sm">
          <Checkbox
            checked={surfaces.has(surface)}
            disabled={isProvisioning}
            onCheckedChange={() => toggle(surface)}
            className="mt-0.5"
          />
          <div className="grid gap-0.5">
            <span className="font-medium">{t(`surface.${surface}`)}</span>
            <span className="text-muted-foreground text-[11px]">{t(`surfaceHelp.${surface}`)}</span>
          </div>
        </label>
      ))}
      <label className="flex items-start gap-2 text-sm">
        <Checkbox
          checked={isProvisioning}
          onCheckedChange={() => toggle("provisioning")}
          className="mt-0.5"
        />
        <div className="grid gap-0.5">
          <span className="font-medium">{t("surface.provisioning")}</span>
          <span className="text-warning text-[11px]">{t("surfaceHelp.provisioning")}</span>
        </div>
      </label>
    </div>
  );
}

/**
 * The caller-scope axes on an api_key (collections + capabilities) plus the
 * per-grant tool-exposure mode, shared by the create wizard and the detail
 * editor so both render identically. Empty selection on either narrowing axis
 * means "All" (unrestricted) — those axes only ever narrow. Built on the
 * searchable {@link SelectableList} so the collections picker scales to hundreds
 * of rows. The server-side command + per-request enforcement are the real gate;
 * this is the governance/manual surface.
 */
/**
 * Capability sets that make each model-override axis meaningful. An empty
 * capability selection means "All" (every implicit bundle), so both axes are
 * relevant then. A knowledge-only grant has no chat-model consumer (search
 * tools are model-less) and no audio tools, so the pickers hide.
 */
const CHAT_MODEL_CAPABILITIES: readonly Capability[] = [
  "file_workbench",
  "deep_retrieve",
  "overview",
  "deep_research",
];

export function chatModelRelevant(caps: ReadonlySet<Capability>): boolean {
  return caps.size === 0 || CHAT_MODEL_CAPABILITIES.some((c) => caps.has(c));
}

export function transcriptionModelRelevant(caps: ReadonlySet<Capability>): boolean {
  return caps.size === 0 || caps.has("audio");
}

export type ModelOverrideProps = {
  completionModels: ModelSelectOption[];
  transcriptionModels: ModelSelectOption[];
  /** Selected override id; "" = deployment default. */
  completionModelId: string;
  transcriptionModelId: string;
  onCompletionModelChange: (id: string) => void;
  onTranscriptionModelChange: (id: string) => void;
};

export function ScopeFields({
  collections,
  selectedCollections,
  onToggleCollection,
  selectedCapabilities,
  onToggleCapability,
  toolExposure,
  onToolExposureChange,
  modelOverrides,
}: {
  collections: CollectionOption[];
  selectedCollections: Set<string>;
  onToggleCollection: (id: string) => void;
  selectedCapabilities: Set<Capability>;
  /** Must be a pure membership flip (both consumers use functional set updates) — the dependency pruning below issues extra flips. */
  onToggleCapability: (cap: Capability) => void;
  toolExposure: ToolExposure;
  onToolExposureChange: (value: ToolExposure) => void;
  /**
   * Model-override pickers, folded into the Advanced section together with
   * tool exposure. Omitted by the embedded mint flows (collection tab, push
   * source, eval) — those grants always use the deployment defaults.
   */
  modelOverrides?: ModelOverrideProps;
}) {
  const t = useTranslations("ApiKeys.scope");
  // Advanced (exposure + model overrides) starts open only when something in
  // it deviates from the defaults — otherwise it folds away to keep the
  // common path at name → collections → capabilities.
  const [showAdvanced, setShowAdvanced] = useState(
    () =>
      toolExposure !== "flat" ||
      Boolean(modelOverrides?.completionModelId) ||
      Boolean(modelOverrides?.transcriptionModelId),
  );

  const collectionItems: SelectableItem[] = collections.map((c) => ({
    id: c.id,
    label: c.name,
    sublabel: c.slug,
  }));
  // Retrieval bundles in the main picker; the explicit-only control planes
  // (management, openwebui_admin) live in their own admin-warned section —
  // leaving the main picker empty ("All") never grants them.
  // Dependent bundles (CAPABILITY_REQUIRES, ANY-OF) can't be checked until a
  // prerequisite is — render them disabled with a "requires …" hint. This
  // applies from the empty ("All") state too: checking a dependent first
  // would create an invalid single-bundle scope.
  // Cluster a dependent with ALL the bundles that can unlock it: every
  // capability that is a prerequisite of (or is itself) a dependent shares the
  // dependent's cluster key, and contiguous cluster members render inside one
  // bordered box. Derived from the graph, so a new dependency groups itself.
  const clusterOf = new Map<Capability, string>();
  for (const [dependent, requiresAnyOf] of Object.entries(CAPABILITY_REQUIRES) as [
    Capability,
    readonly Capability[],
  ][]) {
    for (const prerequisite of requiresAnyOf) clusterOf.set(prerequisite, dependent);
    clusterOf.set(dependent, dependent);
  }

  const capabilityItems: SelectableItem[] = CAPABILITIES.filter(
    (cap) => !isExplicitOnlyCapability(cap),
  ).map((cap) => {
    const requiresAnyOf = CAPABILITY_REQUIRES[cap];
    const unsatisfied =
      requiresAnyOf !== undefined && !requiresAnyOf.some((r) => selectedCapabilities.has(r));
    return {
      id: cap,
      label: t(`capability.${cap}`),
      // The dependency hint is permanent (not only-when-unsatisfied): it
      // explains the cluster box, and toggling prerequisites must not make
      // the row's height jump.
      sublabel:
        requiresAnyOf !== undefined
          ? t(`capabilityRequires.${cap}`)
          : cap === "file_workbench"
            ? t("fileWorkbenchHint")
            : undefined,
      disabled: unsatisfied && !selectedCapabilities.has(cap),
      // The dependent indents within the cluster box — any box member unlocks
      // it, so the nesting belongs to the box, not the row above.
      indent: requiresAnyOf !== undefined,
      group: clusterOf.get(cap),
    };
  });
  const privilegedItems: SelectableItem[] = CAPABILITIES.filter(isExplicitOnlyCapability).map(
    (cap) => ({
      id: cap,
      label: t(`capability.${cap}`),
      sublabel: t(`privilegedSublabel.${cap}`),
    }),
  );

  // Toggle, then prune: unchecking the last prerequisite of a checked
  // dependent unchecks the dependent too, so the selection can never persist
  // a set that write-time validation would reject.
  function handleToggleCapability(cap: Capability) {
    onToggleCapability(cap);
    const next = new Set(selectedCapabilities);
    if (next.has(cap)) next.delete(cap);
    else next.add(cap);
    const pruned = new Set(pruneUnsatisfiedCapabilities([...next]));
    for (const c of next) if (!pruned.has(c)) onToggleCapability(c);
  }

  return (
    <>
      <div className="grid gap-2">
        <Label>{t("collectionsLabel")}</Label>
        <p className="text-muted-foreground text-[11px]">
          {selectedCollections.size === 0 ? t("collectionsAllHint") : t("collectionsSomeHint")}
        </p>
        <SelectableList
          items={collectionItems}
          selected={selectedCollections}
          onToggle={onToggleCollection}
          searchPlaceholder={t("collectionsSearchPlaceholder")}
          emptyText={t("noCollections")}
          noMatchText={t("noCollectionMatch")}
          countLabel={(n) => t("collectionsSelected", { count: n })}
        />
      </div>

      <div className="grid gap-2">
        <Label>{t("capabilitiesLabel")}</Label>
        <p className="text-muted-foreground text-[11px]">
          {selectedCapabilities.size === 0 ? t("capabilitiesAllHint") : t("capabilitiesSomeHint")}
        </p>
        <SelectableList
          items={capabilityItems}
          selected={selectedCapabilities as Set<string>}
          onToggle={(id) => handleToggleCapability(id as Capability)}
          searchPlaceholder=""
          emptyText=""
          monoSublabel={false}
          // The bundle set is small + fixed — no search box.
          searchThreshold={Number.POSITIVE_INFINITY}
        />
      </div>

      <div className="grid gap-2">
        <Label>{t("privilegedLabel")}</Label>
        <p className="text-warning text-[11px]">{t("privilegedHint")}</p>
        <SelectableList
          items={privilegedItems}
          selected={selectedCapabilities as Set<string>}
          onToggle={(id) => onToggleCapability(id as Capability)}
          searchPlaceholder=""
          emptyText=""
          monoSublabel={false}
          searchThreshold={Number.POSITIVE_INFINITY}
        />
      </div>

      <div className="grid justify-items-start gap-3">
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-muted-foreground h-auto px-0 text-xs hover:bg-transparent"
          onClick={() => setShowAdvanced((v) => !v)}
        >
          {showAdvanced ? t("hideAdvanced") : t("showAdvanced")}
        </Button>

        {showAdvanced ? (
          <div className="grid w-full gap-4">
            <div className="grid gap-2">
              <Label>{t("exposureLabel")}</Label>
              <p className="text-muted-foreground text-[11px]">{t("exposureHint")}</p>
              <RadioGroup
                value={toolExposure}
                onValueChange={(v) => onToolExposureChange(v as ToolExposure)}
              >
                <RadioGroupCard
                  value="flat"
                  title={t("exposureFlat")}
                  description={t("exposureFlatHelp")}
                />
                <RadioGroupCard
                  value="discovery"
                  title={t("exposureDiscovery")}
                  description={t("exposureDiscoveryHelp")}
                />
                <RadioGroupCard
                  value="code"
                  title={t("exposureCode")}
                  description={t("exposureCodeHelp")}
                />
              </RadioGroup>
            </div>

            {modelOverrides ? (
              <ModelOverrideFields
                {...modelOverrides}
                selectedCapabilities={selectedCapabilities}
              />
            ) : null}
          </div>
        ) : null}
      </div>
    </>
  );
}

/**
 * Per-grant model overrides — the two model axes that are safe to vary per
 * consumer (neither partitions stored data the way embedding models do).
 * Empty value = the deployment default. Applied on universal endpoints only;
 * template-backed servers keep their pinned model parameters. Rendered by the
 * create wizard and the detail editor; configuration, not access — these never
 * narrow what the grant may reach, only which registered model serves it.
 */
function ModelOverrideFields({
  completionModels,
  transcriptionModels,
  completionModelId,
  transcriptionModelId,
  onCompletionModelChange,
  onTranscriptionModelChange,
  selectedCapabilities,
}: ModelOverrideProps & { selectedCapabilities: ReadonlySet<Capability> }) {
  const t = useTranslations("ApiKeys.scope");
  // Each picker shows only when a granted bundle actually consumes that model
  // (an empty selection = "All" shows both). The consumers null hidden values
  // at save time, so an axis hidden here can never pin a model invisibly.
  const showChat = chatModelRelevant(selectedCapabilities);
  const showTranscription = transcriptionModelRelevant(selectedCapabilities);
  if (!showChat && !showTranscription) return null;
  return (
    <div className="grid gap-2">
      <Label>{t("modelsLabel")}</Label>
      <p className="text-muted-foreground text-[11px]">{t("modelsHint")}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        {showChat ? (
          <div className="grid gap-1.5">
            <Label htmlFor="scope-chat-model" className="text-muted-foreground text-xs">
              {t("chatModelLabel")}
            </Label>
            <ModelSelect
              id="scope-chat-model"
              value={completionModelId}
              options={completionModels}
              placeholder={t("modelDefaultOption")}
              clearLabel={t("modelDefaultOption")}
              onChange={onCompletionModelChange}
            />
          </div>
        ) : null}
        {showTranscription ? (
          <div className="grid gap-1.5">
            <Label htmlFor="scope-transcription-model" className="text-muted-foreground text-xs">
              {t("transcriptionModelLabel")}
            </Label>
            <ModelSelect
              id="scope-transcription-model"
              value={transcriptionModelId}
              options={transcriptionModels}
              placeholder={t("modelDefaultOption")}
              clearLabel={t("modelDefaultOption")}
              onChange={onTranscriptionModelChange}
            />
          </div>
        ) : null}
      </div>
    </div>
  );
}

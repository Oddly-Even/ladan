/**
 * Service presets — the shortcut for services that have nothing to configure.
 *
 * A service whose capabilities all work on what the CALLER sends in
 * (`file_workbench`, `audio`, `dataportal`) has a fully determined tool
 * surface: deployment-default models, no corpus, no per-endpoint knobs. The
 * builder's first two steps ask questions such a service has already answered,
 * which presents accountability work as configuration work.
 *
 * A preset answers Inputs and Behavior up front so the operator lands on
 * Destination — the one genuine choice left — and then Review, which is where
 * consent lives. Nothing is skipped: the publish gates still run, the operator
 * still acknowledges who reaches the service, and the builder's earlier steps
 * stay navigable so a preset can be edited rather than only accepted.
 *
 * What a preset does NOT do is collapse several services into one shared
 * service. Each still buys an accountable credential (own bearer, audit trail,
 * cost attribution, caps, independently revocable), its own destination, and
 * its own purpose/audience feeding the generated steering prompt.
 *
 * Source: src/lib/commands/services.ts (`createServiceDraftCommand`),
 * docs/services.md.
 */
import type { Capability } from "@/lib/mcp/tools/capabilities";
import type { ServiceInputChoice } from "@/lib/schemas/service";
import {
  SERVICE_CAPABILITY_GROUPS,
  type ServiceCapabilityGroup,
} from "@/lib/services/capability-groups";
import { requiresCollections, resolveRuntimePrerequisites } from "@/lib/services/input-paths";
import { SERVICE_PRESET_IDS, type ServicePresetId } from "@/lib/services/preset-ids";

export { SERVICE_PRESET_IDS, type ServicePresetId };

type PresetDefinition = {
  /** Behavior groups the preset turns on. Capabilities derive from these. */
  groups: readonly ServiceCapabilityGroup[];
  /** The Inputs-step answer the preset stands for, persisted on the draft. */
  inputChoices: readonly ServiceInputChoice[];
};

/**
 * Every preset must be collection-less — that is the whole point. A preset over
 * a corpus-reading capability would drop the operator on Destination with no
 * knowledge attached and no step that asks for it. `assertPresetsAreConfigurationFree`
 * pins this, and the unit test runs it over the table.
 */
const PRESETS: Record<ServicePresetId, PresetDefinition> = {
  // Upload a spreadsheet or PDF into the conversation, ask about it, retain
  // nothing. The case that motivated presets.
  fileAnalysis: { groups: ["analyzeFiles"], inputChoices: ["ephemeralFiles"] },
  // Transcription on its own answers "what was said"; pairing it with the
  // workbench is what lets the caller then ask about the transcript.
  audioTranscription: {
    groups: ["analyzeFiles", "transcribeAudio"],
    inputChoices: ["ephemeralFiles"],
  },
  // An external corpus Ladan does not own, so there is nothing to index.
  openData: { groups: ["searchOpenData"], inputChoices: ["externalSources"] },
};

export type ServicePreset = {
  id: ServicePresetId;
  capabilities: Capability[];
  inputChoices: ServiceInputChoice[];
};

export function resolveServicePreset(id: ServicePresetId): ServicePreset {
  const def = PRESETS[id];
  return {
    id,
    capabilities: def.groups.flatMap((group) => [...SERVICE_CAPABILITY_GROUPS[group]]),
    inputChoices: [...def.inputChoices],
  };
}

export function listServicePresets(): ServicePreset[] {
  return SERVICE_PRESET_IDS.map(resolveServicePreset);
}

/**
 * The deployment models a preset needs registered before it can publish. Empty
 * means the preset is ready to use. Surfaced on the preset card so an operator
 * learns about a missing default model BEFORE building, not at the publish gate.
 */
export function presetRuntimePrerequisites(preset: ServicePreset) {
  return resolveRuntimePrerequisites(preset.capabilities);
}

/**
 * Throws when any preset would need a knowledge space. Exported so the unit
 * test asserts the invariant over the whole table rather than a sampled entry.
 */
export function assertPresetsAreConfigurationFree(): void {
  for (const preset of listServicePresets()) {
    if (requiresCollections(preset.capabilities)) {
      throw new Error(
        `service preset "${preset.id}" reads a durable corpus — a preset must be collection-less, or the operator lands on Destination with no step that asks for knowledge`,
      );
    }
  }
}

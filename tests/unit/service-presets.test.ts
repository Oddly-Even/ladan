/**
 * Service presets exist to skip the builder's first two steps. That is only
 * safe while every preset is genuinely configuration-free — a preset over a
 * corpus-reading capability would drop the operator on Destination with no
 * knowledge attached and no remaining step that asks for it, and publication
 * would then fail at `NO_INPUT_PATH` with nowhere to go back to.
 *
 * So the table's invariants are pinned here rather than sampled: every preset
 * is collection-less, every preset's capabilities are real bundles reachable
 * from a behavior group, and no preset violates `CAPABILITY_REQUIRES`.
 */
import { describe, expect, it } from "vitest";

import { unsatisfiedCapabilityDependencies } from "@/lib/mcp/tools/capabilities";
import { SERVICE_CAPABILITIES } from "@/lib/schemas/service";
import { requiresCollections, resolveRuntimePrerequisites } from "@/lib/services/input-paths";
import {
  SERVICE_PRESET_IDS,
  assertPresetsAreConfigurationFree,
  listServicePresets,
  resolveServicePreset,
} from "@/lib/services/presets";

describe("the preset table", () => {
  it("is configuration-free — no preset reads a durable corpus", () => {
    expect(() => assertPresetsAreConfigurationFree()).not.toThrow();
    for (const preset of listServicePresets()) {
      expect(requiresCollections(preset.capabilities)).toBe(false);
    }
  });

  it("declares only real service capabilities", () => {
    const known = new Set<string>(SERVICE_CAPABILITIES);
    for (const preset of listServicePresets()) {
      expect(preset.capabilities.length).toBeGreaterThan(0);
      for (const capability of preset.capabilities) expect(known.has(capability)).toBe(true);
    }
  });

  it("never produces a capability set the dependency validator rejects", () => {
    for (const preset of listServicePresets()) {
      expect(unsatisfiedCapabilityDependencies(preset.capabilities)).toEqual([]);
    }
  });

  it("always answers the Inputs step — an empty answer would reopen the skipped step", () => {
    for (const preset of listServicePresets()) {
      expect(preset.inputChoices.length).toBeGreaterThan(0);
    }
  });

  it("covers every declared id", () => {
    expect(listServicePresets().map((p) => p.id)).toEqual([...SERVICE_PRESET_IDS]);
  });
});

describe("the individual presets", () => {
  it("file analysis is the workbench alone", () => {
    const preset = resolveServicePreset("fileAnalysis");
    expect(preset.capabilities).toEqual(["file_workbench"]);
    expect(preset.inputChoices).toEqual(["ephemeralFiles"]);
    // The workbench needs a default embedding model to materialize at all, and
    // nothing else — a completion model only adds qa/summarize.
    expect(resolveRuntimePrerequisites(preset.capabilities)).toEqual(["embedding"]);
  });

  it("audio transcription carries the workbench too, so the caller can ask about the transcript", () => {
    const preset = resolveServicePreset("audioTranscription");
    expect(preset.capabilities).toContain("audio");
    expect(preset.capabilities).toContain("file_workbench");
    expect(resolveRuntimePrerequisites(preset.capabilities).sort()).toEqual([
      "embedding",
      "transcription",
    ]);
  });

  it("open data needs no deployment model at all", () => {
    const preset = resolveServicePreset("openData");
    expect(preset.capabilities).toEqual(["dataportal"]);
    expect(resolveRuntimePrerequisites(preset.capabilities)).toEqual([]);
  });
});

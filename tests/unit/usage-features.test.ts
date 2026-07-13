/**
 * The pure phase→feature mapping (`features.ts`):
 *   - every CallPhase maps to a FeatureGroup (exhaustiveness)
 *   - capex/opex partition (indexing is the only capex group)
 *   - PHASES_FOR_FEATURE round-trips against PHASE_FEATURE
 *   - featureForPhase is string-tolerant for legacy/unknown phases
 */
import { describe, expect, it } from "vitest";

import {
  FEATURE_GROUP_ORDER,
  FEATURE_KEYS,
  PHASE_FEATURE,
  PHASES_FOR_FEATURE,
  featureForPhase,
  isIndexingPhase,
  type FeatureGroup,
} from "@/lib/usage/features";
import type { CallPhase } from "@/lib/usage/types";

// A representative list of every phase the union carries. Kept in lockstep with
// `CallPhase` by the `satisfies` check below — a missing/extra entry fails to
// compile, so this doubles as an exhaustiveness guard.
const ALL_PHASES = [
  "crawl-embed",
  "crawl-file-embed",
  "migrate-embed",
  "file-ingest-embed",
  "file-ingest-transcribe",
  "push-ingest-embed",
  "search-embed",
  "helper-draft",
  "space-setup",
  "gap-remediation",
  "source-type-advisor",
  "curated-authoring",
  "brief-headline",
  "tag-vocabulary",
  "tag-assignment",
  "insights-embed",
  "insights-label",
  "topic-label",
  "qa-embed",
  "qa-synth",
  "summarize-map",
  "summarize-reduce",
  "deep-retrieve-analyze",
  "deep-retrieve-grade",
  "overview-map",
  "overview-reduce",
  "deep-research-plan",
  "deep-research-synthesize",
  "qa-groundedness",
  "overview-groundedness",
  "deep-research-groundedness",
  "eval-score-faithfulness",
  "eval-score-answer",
  "eval-assistant-chat",
  "mcp-chat-plan",
  "mcp-chat-synth",
  "endpoint-chat-synth",
  "rerank",
] as const satisfies readonly CallPhase[];

describe("PHASE_FEATURE", () => {
  it("classifies every phase into a known feature group", () => {
    for (const phase of ALL_PHASES) {
      const feature = PHASE_FEATURE[phase];
      expect(FEATURE_GROUP_ORDER).toContain(feature);
    }
    // No phase left unmapped (Record is total over the closed union).
    expect(Object.keys(PHASE_FEATURE).sort()).toEqual([...ALL_PHASES].sort());
  });

  it("puts the four optional features under FEATURE_KEYS and the rest always-on", () => {
    const groups = new Set<FeatureGroup>(Object.values(PHASE_FEATURE));
    for (const key of FEATURE_KEYS) expect(groups.has(key)).toBe(true);
    expect(groups.has("indexing")).toBe(true);
    expect(groups.has("retrieval")).toBe(true);
    expect(groups.has("evaluations")).toBe(true);
  });
});

describe("capex / opex partition", () => {
  it("treats indexing as the only capex feature", () => {
    for (const phase of ALL_PHASES) {
      expect(isIndexingPhase(phase)).toBe(PHASE_FEATURE[phase] === "indexing");
    }
  });

  it("buckets the obvious phases the right way", () => {
    expect(featureForPhase("crawl-embed")).toBe("indexing");
    expect(featureForPhase("qa-synth")).toBe("retrieval");
    expect(featureForPhase("endpoint-chat-synth")).toBe("retrieval");
    expect(featureForPhase("helper-draft")).toBe("operator-assist");
    expect(featureForPhase("space-setup")).toBe("operator-assist");
    expect(featureForPhase("insights-label")).toBe("insights");
    expect(featureForPhase("eval-score-answer")).toBe("evaluations");
    expect(featureForPhase("mcp-chat-synth")).toBe("playground");
    expect(featureForPhase("qa-groundedness")).toBe("groundedness");
  });
});

describe("featureForPhase", () => {
  it("returns null for unknown / legacy phases", () => {
    expect(featureForPhase("helper-generate")).toBeNull(); // dropped legacy phase
    expect(featureForPhase("not-a-phase")).toBeNull();
  });
});

describe("PHASES_FOR_FEATURE", () => {
  it("round-trips against PHASE_FEATURE for each disableable feature", () => {
    for (const key of FEATURE_KEYS) {
      const phases = PHASES_FOR_FEATURE[key];
      expect(phases.length).toBeGreaterThan(0);
      for (const phase of phases) expect(PHASE_FEATURE[phase]).toBe(key);
    }
    // The union of all feature phase sets equals every phase that maps to a key.
    const fromIndex = Object.values(PHASES_FOR_FEATURE).flat().sort();
    const expected = ALL_PHASES.filter((p) =>
      (FEATURE_KEYS as string[]).includes(PHASE_FEATURE[p]),
    ).sort();
    expect(fromIndex).toEqual(expected);
  });
});

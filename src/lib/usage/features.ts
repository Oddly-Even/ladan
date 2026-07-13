/**
 * Maps each {@link CallPhase} to the operator-facing **feature** that incurred
 * it. Pure (no DB), so it lives in the fast unit lane alongside
 * `cost-caps-core.ts`.
 *
 * The cost-tracking surfaces slice spend by feature ("how much is the helper /
 * insights / eval machinery costing me?") rather than only by model-kind, and
 * make the optional features actionable (a per-feature toggle + cap). The
 * phase→feature mapping is the join between the raw `usage_event.callPhase`
 * column and those surfaces.
 *
 * `PHASE_FEATURE` is typed `Record<CallPhase, FeatureGroup>` against the closed
 * `CallPhase` union, so adding a phase without classifying it is a compile error.
 */
import type { CallPhase } from "./types";

/**
 * The cost buckets shown to operators. `indexing` is capex (one-time corpus
 * build); everything else is opex. `retrieval` is the core end-user serving
 * path. The remaining five are internal Ladan machinery.
 */
export type FeatureGroup =
  | "indexing"
  | "retrieval"
  | "operator-assist"
  | "insights"
  | "evaluations"
  | "playground"
  | "groundedness";

/** Display order for the feature breakdown (capex first, then serving, then internal). */
export const FEATURE_GROUP_ORDER: FeatureGroup[] = [
  "indexing",
  "retrieval",
  "operator-assist",
  "insights",
  "evaluations",
  "playground",
  "groundedness",
];

/**
 * The subset of features that can be individually disabled and/or capped. The
 * core `indexing`/`retrieval`/`evaluations` groups stay always-on (they are the
 * product) — they get visibility + model-kind caps only.
 */
export type FeatureKey = "operator-assist" | "insights" | "groundedness" | "playground";

export const FEATURE_KEYS: FeatureKey[] = [
  "operator-assist",
  "insights",
  "groundedness",
  "playground",
];

/** Exhaustive phase → feature classification (compile-checked against `CallPhase`). */
export const PHASE_FEATURE: Record<CallPhase, FeatureGroup> = {
  // Indexing (capex) — building the corpus.
  "crawl-embed": "indexing",
  "crawl-file-embed": "indexing",
  "migrate-embed": "indexing",
  "file-ingest-embed": "indexing",
  "file-ingest-transcribe": "indexing",
  "push-ingest-embed": "indexing",
  // Retrieval & answers (opex) — end-user serving.
  "search-embed": "retrieval",
  "qa-embed": "retrieval",
  "qa-synth": "retrieval",
  "summarize-map": "retrieval",
  "summarize-reduce": "retrieval",
  "deep-retrieve-analyze": "retrieval",
  "deep-retrieve-grade": "retrieval",
  "overview-map": "retrieval",
  "overview-reduce": "retrieval",
  "deep-research-plan": "retrieval",
  "deep-research-synthesize": "retrieval",
  "endpoint-chat-synth": "retrieval",
  rerank: "retrieval",
  // Operator assist (helper).
  "helper-draft": "operator-assist",
  "space-setup": "operator-assist",
  "gap-remediation": "operator-assist",
  "source-type-advisor": "operator-assist",
  "curated-authoring": "operator-assist",
  "tag-vocabulary": "operator-assist",
  "tag-assignment": "operator-assist",
  "brief-headline": "operator-assist",
  // Insights gap-mining + space-topic mining.
  "insights-embed": "insights",
  "insights-label": "insights",
  "topic-label": "insights",
  // Evaluations.
  "eval-score-faithfulness": "evaluations",
  "eval-score-answer": "evaluations",
  "eval-assistant-chat": "evaluations",
  // Operator playground (MCP-testing sandbox).
  "mcp-chat-plan": "playground",
  "mcp-chat-synth": "playground",
  // Groundedness scoring (optional per-answer verification).
  "qa-groundedness": "groundedness",
  "overview-groundedness": "groundedness",
  "deep-research-groundedness": "groundedness",
};

/**
 * Feature for a phase string. String-tolerant (read-side rows may carry legacy
 * phases dropped from the union) — returns null for anything unmapped, which the
 * rollups surface as "other".
 */
export function featureForPhase(phase: string): FeatureGroup | null {
  return (PHASE_FEATURE as Record<string, FeatureGroup>)[phase] ?? null;
}

/** Whether a phase is capex (corpus indexing) rather than opex. */
export function isIndexingPhase(phase: string): boolean {
  return featureForPhase(phase) === "indexing";
}

/** The phases that roll up into each disableable/cappable feature. */
export const PHASES_FOR_FEATURE: Record<FeatureKey, CallPhase[]> = (() => {
  const out: Record<FeatureKey, CallPhase[]> = {
    "operator-assist": [],
    insights: [],
    groundedness: [],
    playground: [],
  };
  for (const phase of Object.keys(PHASE_FEATURE) as CallPhase[]) {
    const feature = PHASE_FEATURE[phase];
    if (feature in out) out[feature as FeatureKey].push(phase);
  }
  return out;
})();

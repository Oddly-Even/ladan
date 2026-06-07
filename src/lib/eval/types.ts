/**
 * Domain types for the eval / feedback harness, shared by the Drizzle schema
 * (`.$type<…>()` on the jsonb columns), the runner (`run-eval.ts`), and the
 * UI. Kept free of Node-only imports so client components can import the
 * arm/summary shapes without pulling the DB or MCP layers.
 *
 * The harness is sliced around the *access model*: an eval arm names a real
 * **grant** (an api_key minted for an integration) or a raw **endpoint**
 * (`mcp_server`) plus the **tool** to drive. The runner resolves that arm to the
 * exact tool config a live consumer would get (collections ∩ ceiling,
 * capabilities, the endpoint's model bindings) — so the eval measures what is
 * actually deployed, not a hypothetical retrieval config. See `resolve-arm.ts`.
 */
import type { PageType } from "@/lib/db/chunk-embedding-tables";
import type { SearchHit } from "@/lib/mcp/search-service";

export type { SearchHit };

/** Grain at which a question's `expectedSourceIds` are matched against hits. */
export type MatchGrain = "document" | "chunk";

/**
 * The retrieval-ladder tools an eval arm can drive. The tool fixes the metric
 * family (see `metricKindForTool`): hit-returning tools score positionally;
 * synthesis tools score their prose answer + citation grounding.
 */
export type EvalToolKind = "search_knowledge" | "deep_retrieve" | "overview" | "deep_research";

/** Hit-returning tools → positional metrics; synthesis tools → answer metrics. */
export type MetricKind = "retrieval" | "answer";

export function metricKindForTool(tool: EvalToolKind): MetricKind {
  return tool === "overview" || tool === "deep_research" ? "answer" : "retrieval";
}

/**
 * What an arm is anchored to. A **grant** arm resolves the api_key's collection
 * ceiling + capabilities against the endpoint (what the integration actually
 * sees). An **endpoint** arm is the raw universe with no grant narrowing.
 */
export type EvalArmSource =
  | { kind: "grant"; apiKeyId: string; mcpServerId: string }
  | { kind: "endpoint"; mcpServerId: string };

/**
 * Per-arm "what-if" overrides of the tunable knobs. Each is optional and falls
 * back to the resolved config / tool default — so an operator can A/B a single
 * tweak (e.g. force rerank off) without minting a throwaway endpoint.
 */
export type EvalArmParams = {
  /** `search_knowledge` only — `precise` (chunk snippets) vs `broad` (page-expanded). */
  mode?: "precise" | "broad";
  /** Ranking / synthesis depth. Defaults per tool when omitted. */
  topK?: number;
  /** Restrict to these page types (within the endpoint's own ceiling). */
  types?: PageType[] | null;
  /** `deep_retrieve` only — max retrieval rounds. */
  maxHops?: number;
  /** `null` forces rerank off; `undefined` inherits the endpoint's binding. */
  rerankOverride?: string | null;
};

/**
 * One arm of an eval run, stored verbatim as `eval_run.arm_a` / `arm_b` so a run
 * is reproducible from its row. The *resolved* collections + model bindings are
 * derived at run time from `source` (not frozen here) and snapshotted onto each
 * `eval_result` for auditability.
 */
export type EvalArm = {
  source: EvalArmSource;
  tool: EvalToolKind;
  params?: EvalArmParams;
  /** Optional display label; the UI falls back to a derived "grant · tool" string. */
  label?: string;
};

/**
 * Executor-ready output of `resolveArm` — the concrete config a live request for
 * this (grant/endpoint, tool) would run, after capability gating + the
 * collection-ceiling intersection + per-arm overrides. Plain primitives only
 * (no MCP imports) so it can be snapshotted into a result row.
 */
export type ResolvedArm = {
  tool: EvalToolKind;
  metricKind: MetricKind;
  /** Collections after intersecting the endpoint config with the grant ceiling. */
  collectionIds: string[];
  /** The shared embedding model of the resolved collections / universal endpoint. */
  embeddingModelId: string;
  /** Effective tunable params (per-arm overrides applied over tool/endpoint defaults). */
  mode: "precise" | "broad";
  topK: number;
  types?: PageType[] | null;
  maxHops: number;
  /** From the endpoint binding (or the arm's rerankOverride). null when off. */
  rerankModelId: string | null;
  /** Required for deep_retrieve / overview / deep_research; null for search_knowledge. */
  completionModelId: string | null;
};

/**
 * Author-facing mirror of one expected source — the human-readable label the
 * author picked. NOT used for positional scoring (that reads `expectedSourceIds`),
 * so the question editor can show what each id refers to. `url` IS used for
 * synthesis citation grounding (prose citations are URL-keyed, not id-keyed).
 */
export type ExpectedSource = { id: string; label: string; url?: string; note?: string };

/**
 * One result of the question-authoring search preview — a hit projected down to
 * what the picker needs. `matchId` is already grain-resolved (`hitMatchId`), so
 * selecting a hit stores exactly the id scoring will compare against.
 */
export type PreviewHit = {
  matchId: string;
  label: string;
  url: string;
  snippet: string;
  score: number;
  sourceType: SearchHit["sourceType"];
  /** Page range / heading path, for chunk-grain disambiguation. */
  locator?: string | null;
};

/**
 * Citation a synthesis tool emitted, projected to what scoring + the UI need.
 * Grounding matches by `url` (prose citations are URL-keyed — the thin citation
 * shape carries no chunk/source id to grain-resolve against `expectedSourceIds`).
 */
export type EvalCitation = {
  n: number;
  title: string | null;
  url: string;
  score: number;
};

/** Deterministic positional metrics for one retrieval-arm question. */
export type ScoredArm = {
  hitIds: string[];
  hitScores: number[];
  precisionAtK: number[];
  mrr: number;
  ndcg: number;
};

/** Precision/recall of a synthesis answer's citations against the expected ids. */
export type CitationScore = { precision: number; recall: number };

/** Mean positional metrics across all questions for a retrieval arm. */
export type RetrievalRollup = {
  metricKind: "retrieval";
  meanPrecisionAtK: number[];
  meanMrr: number;
  meanNdcg: number;
  /** Faithfulness judge mean. Present only when the run had a judge. */
  meanJudgeScore?: number;
  meanLatencyMs: number;
};

/** Mean answer metrics across all questions for a synthesis arm. */
export type AnswerRollup = {
  metricKind: "answer";
  meanCitationPrecision: number;
  meanCitationRecall: number;
  /** Answer-quality judge mean. Present only when the run had a judge. */
  meanAnswerScore?: number;
  meanLatencyMs: number;
};

/** Per-arm rollup; the metric family is fixed by the arm's tool. */
export type ArmRollup = RetrievalRollup | AnswerRollup;

/** Aggregate written onto `eval_run.summary` when the run finishes. */
export type EvalRunSummary = {
  a: ArmRollup;
  b?: ArmRollup;
  questionCount: number;
  /** Count of (question × variant) judge calls that errored. Omitted when none. */
  judgeFailures?: number;
};

export type EvalRunStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

/**
 * Live progress of a set's most recent run (any status). `total` is
 * `questionCount × arms` (arms = 2 when the run has an arm B); `done` is the
 * `eval_result` rows written so far — the runner persists them incrementally,
 * so polling this gives a live progress bar that also lets the banner linger in
 * a terminal state once the run finishes. Null when the set has no runs.
 */
export type EvalRunProgress = {
  runId: string;
  status: EvalRunStatus;
  done: number;
  total: number;
};

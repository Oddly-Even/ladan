/**
 * Domain types for the eval / feedback harness, shared by the Drizzle schema
 * (`.$type<…>()` on the jsonb columns), the runner (`run-eval.ts`), and the
 * UI. Kept free of Node-only imports so client components can import the
 * config/summary shapes without pulling the DB or MCP layers.
 */
import type { PageType } from "@/lib/db/chunk-embedding-tables";
import type { SearchHit } from "@/lib/mcp/search-service";

export type { SearchHit };

/** Grain at which a question's `expectedSourceIds` are matched against hits. */
export type MatchGrain = "document" | "chunk";

/**
 * One retrieval arm of an eval run. Maps onto `searchKnowledge` options plus an
 * optional rerank pass — the same knobs an operator tunes on a `search_knowledge`
 * tool. Stored verbatim as the `config_a` / `config_b` jsonb so a run is fully
 * reproducible from its row.
 */
export type EvalConfig = {
  /** `precise` → chunk-level snippets (expand=false); `broad` → page-expanded. */
  mode: "precise" | "broad";
  topK: number;
  /** Restrict to these page types. Omit/null → every type in the collection. */
  types?: PageType[] | null;
  /** Defense-in-depth; normally derived from the collection. Must match if set. */
  embeddingModelId?: string | null;
  /** When set, over-fetch then rerank down to topK (precise-style). */
  rerankModelId?: string | null;
};

/**
 * Author-facing mirror of one expected source — the human-readable label/URL the
 * author pasted in. NOT used for scoring (scoring reads `expectedSourceIds`);
 * purely so the question editor can show what each id refers to.
 */
export type ExpectedSource = { id: string; label: string; note?: string };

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

/** Mean positional metrics across all questions for one arm. */
export type ArmRollup = {
  meanPrecisionAtK: number[];
  meanMrr: number;
  meanNdcg: number;
  /** Present only when the run had a judge. */
  meanJudgeScore?: number;
  meanLatencyMs: number;
};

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
 * `questionCount × arms` (arms = 2 when the run has a config B); `done` is the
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

/** Deterministic positional metrics for one question × variant. */
export type ScoredArm = {
  hitIds: string[];
  hitScores: number[];
  precisionAtK: number[];
  mrr: number;
  ndcg: number;
};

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
import type { FormatFamily } from "@/lib/mcp/format-families";
import type { SearchHit } from "@/lib/mcp/search-service";

export type { SearchHit };

/** Grain at which a question's `expectedSourceIds` are matched against hits. */
export type MatchGrain = "document" | "chunk";

/**
 * What an eval arm drives. The four retrieval-ladder tools are invoked
 * DIRECTLY with the question as the query; `assistant_chat` instead puts a
 * host LLM in the loop — the model gets the grant's real steering prompt +
 * real tool surface and *chooses* which tools to call, simulating a
 * downstream integration (an OpenWebUI model / Eneo assistant). The tool
 * fixes the metric family (see `metricKindForTool`).
 */
export type EvalToolKind =
  | "search_knowledge"
  | "deep_retrieve"
  | "overview"
  | "deep_research"
  | "assistant_chat";

/**
 * Hit-returning tools → positional metrics; synthesis tools → answer metrics;
 * assistant_chat → toolflow metrics (tool selection + the answer family).
 */
export type MetricKind = "retrieval" | "answer" | "toolflow";

export function metricKindForTool(tool: EvalToolKind): MetricKind {
  if (tool === "assistant_chat") return "toolflow";
  return tool === "overview" || tool === "deep_research" ? "answer" : "retrieval";
}

/**
 * What an arm is anchored to. A **grant** arm resolves the api_key's collection
 * ceiling + capabilities against the endpoint (what the integration actually
 * sees). An **endpoint** arm is the raw universe with no grant narrowing.
 * `mcpServerId` is required for direct tool arms (they drive ONE endpoint's
 * tool config) and absent for `assistant_chat` arms, which run over the
 * grant's whole virtual surface — the Zod schemas enforce the split.
 */
export type EvalArmSource =
  | { kind: "grant"; apiKeyId: string; mcpServerId?: string }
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
  /** Caller-side content-tag filter (ANY-of vocabulary keys) — A/B a tag slice. */
  tags?: string[] | null;
  /** Caller-side format-family filter (`pdf`, `word`, …). */
  formats?: FormatFamily[] | null;
  /** `deep_retrieve` only — max retrieval rounds. */
  maxHops?: number;
  /** `null` forces rerank off; `undefined` inherits the endpoint's binding. */
  rerankOverride?: string | null;
};

/**
 * Config of an `assistant_chat` arm — the simulated downstream host. Present
 * iff `tool === "assistant_chat"` (a flat sibling of `params` rather than a
 * discriminated union so stored `arm_a`/`arm_b` jsonb rows and the run/UI
 * plumbing keep one shape; the Zod schema enforces the invariant).
 */
export type EvalAssistantParams = {
  /** Host completion model driving the loop. Per-arm so A/B across models works. */
  hostCompletionModelId: string;
  /** Tool exposure the simulated host connects at (mirrors the wire's `?tools=`). */
  exposure: "flat" | "discovery";
  /**
   * System prompt variant under test. `null` = the grant's real generated
   * steering prompt (`buildAssistantSteeringPrompt`) — what provisioning
   * splices into OpenWebUI/Eneo. A string is an operator-edited variant for A/B.
   */
  steeringPromptOverride: string | null;
  /** Agentic-loop step cap. Defaults to 12 (the playground's MAX_STEPS). */
  maxSteps?: number;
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
  /** Required for `assistant_chat` arms (grant sources only); absent otherwise. */
  assistant?: EvalAssistantParams;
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
  tool: Exclude<EvalToolKind, "assistant_chat">;
  metricKind: MetricKind;
  /** Collections after intersecting the endpoint config with the grant ceiling. */
  collectionIds: string[];
  /** The shared embedding model of the resolved collections (eval arms pin one). */
  embeddingModelId: string;
  /** Effective tunable params (per-arm overrides applied over tool/endpoint defaults). */
  mode: "precise" | "broad";
  topK: number;
  types?: PageType[] | null;
  /** Caller-side tag narrowing under test; the grant/endpoint tag slice applies separately. */
  tags?: string[] | null;
  formats?: FormatFamily[] | null;
  /** The resolved tag slice (grant `knowledge_tags` / endpoint config `tags`). */
  tagCeiling?: string[] | null;
  maxHops: number;
  /** From the endpoint binding (or the arm's rerankOverride). null when off. */
  rerankModelId: string | null;
  /** Required for deep_retrieve / overview / deep_research; null for search_knowledge. */
  completionModelId: string | null;
};

/**
 * Executor-ready output of `resolveArm` for an `assistant_chat` arm. Unlike
 * `ResolvedArm` there is no endpoint, pinned embedding model, or per-tool
 * tunables — the host model drives the grant's whole virtual tool surface
 * (everything its ceiling reaches), exactly as a provisioned integration does.
 */
export type ResolvedAssistantArm = {
  tool: "assistant_chat";
  metricKind: "toolflow";
  apiKeyId: string;
  hostCompletionModelId: string;
  exposure: "flat" | "discovery";
  /**
   * The resolved system prompt the simulated host runs under — the arm's
   * override, or the grant's generated steering prompt. Snapshotted into each
   * result's transcript so a run stays auditable after the prompt changes.
   */
  systemPrompt: string;
  maxSteps: number;
  /** Wire tool name → tool kind, so routing metrics survive per-endpoint renames. */
  toolKindByName: Record<string, string>;
  /** Collections after intersecting the endpoint config with the grant ceiling. */
  collectionIds: string[];
};

export type AnyResolvedArm = ResolvedArm | ResolvedAssistantArm;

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

/**
 * One entry of an assistant-arm conversation transcript — persisted per result
 * so operators can see WHY a routing metric scored the way it did. Bodies are
 * size-capped at write time (see `assistant-chat.ts`); `truncated` marks that
 * some tool-result bodies were dropped to fit.
 */
export type EvalTranscriptItem =
  | { type: "system"; text: string }
  | { type: "user"; text: string }
  | { type: "tool_call"; name: string; toolKind: string | null; args: string }
  | { type: "tool_result"; name: string; text: string; isError: boolean }
  | { type: "assistant"; text: string };

export type EvalTranscript = { items: EvalTranscriptItem[]; truncated: boolean };

/**
 * Deterministic tool-selection metrics for one assistant-arm question, computed
 * from the ordered tool-call sequence (see `tool-categories.ts` for what counts
 * as a knowledge call vs an ignored helper/meta call).
 */
export type ToolflowScore = {
  /** Any call at all, including helper/meta tools. */
  calledAnyTool: boolean;
  /** Calls to knowledge-category tools (the routable set). */
  knowledgeCalls: number;
  /** First knowledge call's kind ∈ expectedTools. Null when the question doesn't score routing. */
  routingFirstCorrect: boolean | null;
  /** Any knowledge call's kind ∈ expectedTools. Null when unscored. */
  routingAnyCorrect: boolean | null;
  /** Knowledge calls whose kind ∉ expectedTools. Null when expectedTools is empty. */
  extraneousCalls: number | null;
  stepsUsed: number;
};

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

/**
 * Mean toolflow metrics across all questions for an assistant arm. The optional
 * fields average over sub-populations (routing-scored / no-tool questions) and
 * are omitted when their population is empty, like `meanJudgeScore`.
 */
export type ToolflowRollup = {
  metricKind: "toolflow";
  /**
   * Of the tool-expected questions (noToolExpected excluded — for those NOT
   * calling is correct), the fraction where the host made ≥1 knowledge call.
   * The headline "did the steering prompt work at all" number.
   */
  toolCallRate: number;
  /** Mean routingFirstCorrect over routing-scored questions. */
  routingAccuracy?: number;
  /** Mean routingAnyCorrect over routing-scored questions. */
  routingAnyRate?: number;
  /** Over noToolExpected questions: fraction that correctly made NO knowledge call. */
  noToolCompliance?: number;
  /** Mean extraneous knowledge calls over routing-scored questions. */
  meanExtraneousCalls?: number;
  meanStepsUsed: number;
  meanCitationPrecision: number;
  meanCitationRecall: number;
  /** Answer-quality judge mean. Present only when the run had a judge. */
  meanAnswerScore?: number;
  meanLatencyMs: number;
};

/** Per-arm rollup; the metric family is fixed by the arm's tool. */
export type ArmRollup = RetrievalRollup | AnswerRollup | ToolflowRollup;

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

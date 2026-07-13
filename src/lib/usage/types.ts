/**
 * Types shared across the token-usage / cost-tracking modules.
 *
 * `CallPhase` is the closed enum operators query by. Adding a new
 * call site means adding a literal here AND updating the `usage_event`
 * CHECK constraint in `src/lib/db/schema.ts` — the DB enforces it too.
 */

export type CallPhase =
  | "crawl-embed"
  | "crawl-file-embed"
  | "migrate-embed"
  | "file-ingest-embed"
  | "file-ingest-transcribe"
  | "push-ingest-embed"
  | "search-embed"
  // Operator-assist (the "helper" feature): the ✨ draft buttons + the
  // goal-first space-setup and gap-remediation assistants. Split out of the
  // former single "helper-generate" so helper cost is sliceable on its own.
  | "helper-draft"
  | "space-setup"
  | "gap-remediation"
  | "source-type-advisor"
  | "curated-authoring"
  // Morgonbriefen: the daily headline/lead-in generation (background).
  | "brief-headline"
  // Controlled-vocabulary tagging: proposing the taxonomy and classifying
  // resources against the approved set.
  | "tag-vocabulary"
  | "tag-assignment"
  // Insights gap-mining (background): clustering embeddings + the cluster
  // theme/action labeling. Previously unrecorded.
  | "insights-embed"
  | "insights-label"
  // Space-topic mining (background): labeling per-space document clusters.
  | "topic-label"
  | "qa-embed"
  | "qa-synth"
  | "summarize-map"
  | "summarize-reduce"
  | "deep-retrieve-analyze"
  | "deep-retrieve-grade"
  | "overview-map"
  | "overview-reduce"
  | "deep-research-plan"
  | "deep-research-synthesize"
  | "qa-groundedness"
  | "overview-groundedness"
  | "deep-research-groundedness"
  | "eval-score-faithfulness"
  | "eval-score-answer"
  // Assistant-arm evals: the simulated host model's own agentic-loop calls
  // (the tools it invokes attribute their internal cost as on the live path).
  | "eval-assistant-chat"
  | "mcp-chat-plan"
  | "mcp-chat-synth"
  // Public/preview completion-endpoint chat synthesis. Distinct from the
  // operator playground (`mcp-chat-*`) so end-user serving cost isn't
  // bucketed under the playground feature.
  | "endpoint-chat-synth"
  | "rerank";

export type ProviderKind = "openai" | "anthropic" | "openai-compatible";

export type ModelKind = "embedding" | "completion" | "rerank" | "transcription";

/**
 * Contextual attribution carried alongside every LLM call. Optional
 * fields default to NULL in `usage_event`. Threaded down from the
 * outermost entry point (HTTP route / worker processor) into the
 * AI SDK call site.
 */
export type UsageAttribution = {
  phase: CallPhase;
  mcpServerId?: string | null;
  mcpSessionId?: string | null;
  toolName?: string | null;
  collectionId?: string | null;
  uploadedFileId?: string | null;
  crawlRunId?: string | null;
  evalRunId?: string | null;
  departmentId?: string | null;
  /**
   * The authenticating grant (`api_key.id`) for serving cost — set on MCP wire
   * traffic and completion-endpoint chat so spend is attributable to the
   * integration that incurred it. Null for indexing / insights / eval / helper
   * / operator-playground paths (no grant).
   */
  apiKeyId?: string | null;
};

/**
 * Pricing for one model row, in its native currency. `currency` and the
 * required `inputPerMillion` are filled together or all NULL — enforced
 * by the DB CHECK on each model table. `outputPerMillion` is required
 * for completion models and absent for embeddings. `cachedInputPerMillion`
 * is independently optional.
 *
 * Values are decimal strings (postgres-js returns `numeric` as string by
 * default; we keep them as strings end-to-end to avoid float drift).
 */
export type ModelPricing = {
  currency: string;
  /** Per-million-token input rate. Required for embedding, completion, and rerank. */
  inputPerMillion?: string | null;
  outputPerMillion?: string | null;
  cachedInputPerMillion?: string | null;
  /** Per-minute-of-audio rate. Required for transcription (billed by duration, not tokens). */
  pricePerMinute?: string | null;
} | null;

/**
 * Raw token counts as returned by the Vercel AI SDK `result.usage` shape.
 * All fields are optional because providers report different subsets and
 * the SDK normalizes missing fields to `undefined`.
 */
export type UsageTokens = {
  inputTokens?: number;
  outputTokens?: number;
  cachedInputTokens?: number;
  reasoningTokens?: number;
};

/**
 * Output of `computeCost`. Decimal strings preserve numeric(18,8)
 * precision exactly through the boundary. `total === null` iff any
 * required component is null — currency must also be null in that case.
 */
export type ComputedCost = {
  currency: string | null;
  costInput: string | null;
  costOutput: string | null;
  costTotal: string | null;
};

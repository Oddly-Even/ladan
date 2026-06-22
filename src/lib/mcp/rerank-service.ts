/**
 * Rerank a candidate set of search hits with an operator-configured rerank
 * model, then return them reordered by relevance. Used by `search_knowledge`
 * (`precise` mode) and `deep_retrieve`.
 *
 * Resilience (ADR §5 substitutability): reranking is a best-effort *quality*
 * boost layered over the dense kNN. Any failure — model not found, provider
 * down, malformed response — logs and falls back to the input order (trimmed
 * to `topN`). A rerank outage must never turn a working search into an error.
 *
 * Billing: one rerank call = one search. A `usage_event` (kind/modelKind
 * `rerank`, phase `rerank`) is recorded per successful call.
 */
import { trace } from "@opentelemetry/api";
import { logger } from "@/lib/logger";
import { localityClearance } from "@/lib/confidentiality/levels";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { resolveRerankModel } from "@/lib/providers/rerank-models";
import { rerankerForCredential, type RerankClient } from "@/lib/providers/reranker";
import type { SearchHit } from "@/lib/mcp/search-service";
import { assertCostCapAllows, CostCapExceededError } from "@/lib/usage/cost-caps";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import type { UsageAttribution } from "@/lib/usage/types";

const log = logger.child({ component: "rerank-service" });

/**
 * Default context window when a rerank model declares none — the bge-reranker
 * family (the common open option) caps at 512 tokens, and a document over the
 * window makes the provider 400 the whole request.
 */
const DEFAULT_RERANK_MAX_INPUT_TOKENS = 512;
/**
 * Conservative chars-per-token for the budget→char conversion. Swedish on a
 * multilingual reranker (XLM-RoBERTa-style) tokenizes aggressively — empirically
 * ~2.9 chars/token — so we assume an even denser 2.5 to leave headroom. Setting
 * this *at or below* the true minimum is what keeps every (query, document) pair
 * inside the window; 3.0 was too liberal (a 512-window doc came back 523 tokens).
 */
const RERANK_CHARS_PER_TOKEN = 2.5;
/** Floor so the query never starves a document down to nothing. */
const RERANK_MIN_DOC_TOKENS = 64;
/** Special tokens the model wraps each pair in (CLS/SEP …), plus slack. */
const RERANK_SPECIAL_TOKENS = 8;

function truncateForRerank(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return text.slice(0, Math.max(maxChars - 1, 0)).trimEnd() + "…";
}

export type RerankDeps = {
  /** Inject a deterministic reranker in tests (bypasses provider resolution). */
  rerank?: RerankClient;
};

export type RerankHitsInput = {
  rerankModelId: string;
  query: string;
  hits: SearchHit[];
  /** Final number of hits to return after reranking. */
  topN: number;
  attribution: Omit<UsageAttribution, "phase">;
};

/**
 * Reorder `hits` by the rerank model's relevance scores and return the top
 * `topN`. Falls back to the input order (trimmed) on any failure.
 */
export async function rerankHits(
  input: RerankHitsInput,
  deps: RerankDeps = {},
): Promise<SearchHit[]> {
  const { query, hits, topN } = input;
  if (hits.length === 0) return [];

  // Cost-cap gate. Reranking is a best-effort quality boost, so a capped
  // budget degrades to dense order quietly instead of erroring the search —
  // an explicit pre-check (not the catch below) to avoid a noisy error log
  // on every call while capped.
  try {
    await assertCostCapAllows("rerank");
  } catch (err) {
    if (err instanceof CostCapExceededError) {
      log.info({ scope: err.scope }, "rerank cost cap reached; falling back to dense order");
      return hits.slice(0, topN);
    }
    throw err;
  }

  try {
    return await withLlmSpan("rerank", async () => {
      const resolved = await resolveRerankModel(input.rerankModelId);
      let client = deps.rerank;
      if (!client) {
        const cred = await loadProviderCredential(resolved.providerCredentialId);
        if (!cred)
          throw new Error(`provider_credential ${resolved.providerCredentialId} not found`);
        // Egress-trust observability: every rerank ships candidate text to this
        // model, so record where it goes. A trace query for
        // `ladan.model.data_locality = external` surfaces reranks that left the
        // operator's infrastructure (the confidentiality gate's runtime signal).
        const span = trace.getActiveSpan();
        span?.setAttribute("ladan.model.data_locality", cred.dataLocality);
        span?.setAttribute("ladan.model.clearance", localityClearance(cred.dataLocality));
        client = rerankerForCredential(cred, resolved.modelName);
      }

      // The reranker scores each (query, document) pair against a single
      // context window, so the query eats into every document's budget. Truncate
      // both to fit — a document over the window otherwise 400s the whole call.
      const maxTokens = resolved.maxInputTokens ?? DEFAULT_RERANK_MAX_INPUT_TOKENS;
      // Spend the window on content only — the model's special tokens are free.
      const contentTokenBudget = Math.max(maxTokens - RERANK_SPECIAL_TOKENS, RERANK_MIN_DOC_TOKENS);
      const totalCharBudget = Math.floor(contentTokenBudget * RERANK_CHARS_PER_TOKEN);
      const minDocChars = Math.floor(RERANK_MIN_DOC_TOKENS * RERANK_CHARS_PER_TOKEN);
      const safeQuery = truncateForRerank(query, Math.max(totalCharBudget - minDocChars, 0));
      // The query is concatenated with every document, so reserve its length too.
      const docCharBudget = Math.max(totalCharBudget - safeQuery.length, minDocChars);
      const documents = hits.map((h) => truncateForRerank(h.text, docCharBudget));

      const startedAt = Date.now();
      const { results, tokens } = await client.rerank(safeQuery, documents, topN);
      const latencyMs = Date.now() - startedAt;

      // Input-billed per million tokens, on the count the provider reported in
      // its `/rerank` usage block. When the provider omits usage (`tokens` is
      // null — e.g. a Cohere-style server), record the call uncosted by passing
      // `pricing: null` rather than billing zero tokens against a real rate.
      await recordLlmUsage({
        kind: "rerank",
        provider: resolved.providerKind,
        modelKind: "rerank",
        modelId: resolved.rerankModelId,
        modelName: resolved.modelName,
        pricing: tokens != null ? resolved.pricing : null,
        tokens: { inputTokens: tokens ?? undefined },
        latencyMs,
        attribution: { ...input.attribution, phase: "rerank" },
      });

      if (results.length === 0) return hits.slice(0, topN);
      // Results arrive ordered by descending relevance; map back to hits.
      const reordered = results.map((r) => hits[r.index]!).filter(Boolean);
      return reordered.slice(0, topN);
    });
  } catch (err) {
    log.error(
      { err: err instanceof Error ? err.message : String(err), rerankModelId: input.rerankModelId },
      "rerank failed; falling back to dense order",
    );
    return hits.slice(0, topN);
  }
}

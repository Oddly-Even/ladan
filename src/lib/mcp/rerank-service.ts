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
import { logger } from "@/lib/logger";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { resolveRerankModel } from "@/lib/providers/rerank-models";
import { rerankerForCredential, type RerankClient } from "@/lib/providers/reranker";
import type { SearchHit } from "@/lib/mcp/search-service";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import type { UsageAttribution } from "@/lib/usage/types";

const log = logger.child({ component: "rerank-service" });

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

  try {
    return await withLlmSpan("rerank", async () => {
      const resolved = await resolveRerankModel(input.rerankModelId);
      let client = deps.rerank;
      if (!client) {
        const cred = await loadProviderCredential(resolved.providerCredentialId);
        if (!cred)
          throw new Error(`provider_credential ${resolved.providerCredentialId} not found`);
        client = rerankerForCredential(cred, resolved.modelName);
      }

      const startedAt = Date.now();
      const { results, tokens } = await client.rerank(
        query,
        hits.map((h) => h.text),
        topN,
      );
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

/**
 * Reranker client — a thin wrapper over the provider's Cohere-style
 * `POST {baseUrl}/rerank` endpoint (Berget, vLLM, GPUStack, Cohere-compatible
 * gateways). The Vercel AI SDK has no rerank primitive and OpenAI exposes no
 * rerank endpoint, so this is a direct `fetch` — but it rides the existing
 * `openai-compatible` credential kind (baseUrl + bearer key), so no new
 * provider kind is needed.
 *
 * The cleartext API key never leaves this module — decrypted, closed over by
 * the returned client, never logged.
 */
import { decryptString } from "@/lib/crypto/encryption";
import type { ProviderCredentialRow } from "./types";

/** One reranked document: its original index + the model's relevance score. */
export type RerankResult = { index: number; relevanceScore: number };

/**
 * A rerank response: the reordered results plus the provider-reported input
 * token count (`null` when the provider omits a `usage` block — e.g. a
 * Cohere/Jina-style server). `tokens` drives per-million-token billing; a
 * `null` records the call uncosted rather than fabricating a number.
 */
export type RerankResponse = { results: RerankResult[]; tokens: number | null };

export type RerankClient = {
  /**
   * Rerank `documents` against `query`, returning results ordered by
   * descending relevance. `topN` caps how many the provider returns.
   */
  rerank(query: string, documents: string[], topN?: number): Promise<RerankResponse>;
};

type RerankItem = { index?: number; relevance_score?: number; relevanceScore?: number };
type RerankApiResponse = {
  // OpenAI-style list envelope (Berget, Infinity, vLLM /v1/rerank):
  //   { object: "list", data: [{ index, relevance_score }], usage: { total_tokens } }
  // Cohere/Jina-style: { results: [...] } with no token usage. Accept both;
  // `usage` is read for billing when present.
  data?: RerankItem[];
  results?: RerankItem[];
  usage?: { prompt_tokens?: number; total_tokens?: number };
};

function rerankEndpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/rerank`;
}

/**
 * Build a reranker against an OpenAI-compatible base URL. Posts
 * `{ model, query, documents, top_n }`; parses the OpenAI-style list envelope
 * `{ data: [{ index, relevance_score }], usage: { total_tokens } }` (also
 * tolerating the Cohere-style `{ results: [...] }`). Returns the reordered
 * results plus the provider's input token count for per-million billing.
 */
function openAiCompatibleReranker(
  baseUrl: string,
  apiKey: string,
  modelName: string,
): RerankClient {
  return {
    async rerank(query, documents, topN) {
      if (documents.length === 0) return { results: [], tokens: null };
      const res = await fetch(rerankEndpoint(baseUrl), {
        method: "POST",
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify({
          model: modelName,
          query,
          documents,
          ...(topN != null ? { top_n: topN } : {}),
        }),
      });
      if (!res.ok) {
        const body = await res.text().catch(() => "");
        throw new Error(`rerank request failed: HTTP ${res.status} ${body.slice(0, 200)}`);
      }
      const json = (await res.json()) as RerankApiResponse;
      const items = json.data ?? json.results ?? [];
      const results = items
        .map((r) => ({
          index: r.index ?? -1,
          relevanceScore: r.relevance_score ?? r.relevanceScore ?? 0,
        }))
        .filter((r) => r.index >= 0 && r.index < documents.length);
      const tokens = json.usage?.total_tokens ?? json.usage?.prompt_tokens ?? null;
      return { results, tokens };
    },
  };
}

/**
 * Materialize a `RerankClient` from a provider credential. Reranking needs a
 * base URL (the Cohere-style endpoint), so only `openai-compatible`
 * credentials qualify — `openai` / `anthropic` have no rerank endpoint.
 */
export function rerankerForCredential(
  cred: ProviderCredentialRow,
  modelName: string,
): RerankClient {
  const apiKey = decryptString(cred.apiKeyEncrypted);
  switch (cred.kind) {
    case "openai-compatible": {
      if (!cred.baseUrl) {
        throw new Error(`provider_credential ${cred.id} is openai-compatible but has no baseUrl`);
      }
      return openAiCompatibleReranker(cred.baseUrl, apiKey, modelName);
    }
    case "openai":
    case "anthropic": {
      throw new Error(
        "reranking requires an openai-compatible provider with a baseUrl (e.g. Berget); " +
          `provider_credential ${cred.id} is "${cred.kind}"`,
      );
    }
  }
}

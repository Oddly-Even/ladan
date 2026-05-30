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

export type RerankClient = {
  /**
   * Rerank `documents` against `query`, returning results ordered by
   * descending relevance. `topN` caps how many the provider returns.
   */
  rerank(query: string, documents: string[], topN?: number): Promise<RerankResult[]>;
};

type RerankApiResponse = {
  results?: Array<{ index?: number; relevance_score?: number; relevanceScore?: number }>;
};

function rerankEndpoint(baseUrl: string): string {
  return `${baseUrl.replace(/\/+$/, "")}/rerank`;
}

/**
 * Build a Cohere-style reranker against an OpenAI-compatible base URL.
 * Posts `{ model, query, documents, top_n }`; parses
 * `{ results: [{ index, relevance_score }] }`.
 */
function openAiCompatibleReranker(
  baseUrl: string,
  apiKey: string,
  modelName: string,
): RerankClient {
  return {
    async rerank(query, documents, topN) {
      if (documents.length === 0) return [];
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
      const results = json.results ?? [];
      return results
        .map((r) => ({
          index: r.index ?? -1,
          relevanceScore: r.relevance_score ?? r.relevanceScore ?? 0,
        }))
        .filter((r) => r.index >= 0 && r.index < documents.length);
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

/**
 * Cache-aware wrapper around `embedAll`. Tier 1 of the two-tier embedding
 * store: a global, content-addressed cache (`embedding_cache`) keyed by
 * `(model_key, sha256(passagePrefix ‖ text))` holding the model's native
 * vector. An identical input string is embedded by the API at most once,
 * ever — subsequent calls (re-crawls, a second collection on the same model,
 * duplicated boilerplate across pages) are pure cache hits.
 *
 * The returned `inputTokens` / `latencyMs` reflect ONLY the cache-miss API
 * call, so the `usage_event` ledger stays honest: cache hits cost nothing.
 *
 * Vectors are NOT written to any search index here — the async reconcile
 * worker copies them from this cache into the per-(collection,type) Tier-2
 * tables. This wrapper's only side effect is populating the cache.
 */
import type { EmbeddingModel } from "ai";
import {
  embeddingInputHash,
  lookupCachedEmbeddings,
  putCachedEmbeddings,
} from "@/lib/db/chunk-embedding-tables";
import type { CallPhase, UsageAttribution } from "@/lib/usage/types";
import { embedAll, type EmbedAllOptions, type EmbedAllResult } from "./embedding";

export type EmbedCacheKey = {
  /** `embedding_model.seq` — the stable cache partition key. */
  modelKey: number;
  /** Prepended to each text before embedding; part of the cache hash. */
  passagePrefix: string;
};

export async function embedAllCached(
  texts: string[],
  model: EmbeddingModel,
  cache: EmbedCacheKey,
  telemetryPhase?: CallPhase,
  telemetryAttribution?: Omit<UsageAttribution, "phase">,
  options: EmbedAllOptions = {},
  /**
   * Optional parallel array: the string actually sent to the embedding API for
   * each entry, while the cache key/hash is still derived from `texts[i]`. Used
   * by file-ingest to embed a cleaned variant (image markdown collapsed to alt
   * text) while keeping the cache addressed by the persisted `chunk.text` — the
   * exact key the reconcile worker recomputes. When omitted, the cache content
   * IS the cache key (the normal case). Must match `texts` in length.
   */
  embedInputs?: string[],
): Promise<EmbedAllResult> {
  if (texts.length === 0) {
    return { embeddings: [], inputTokens: 0, latencyMs: 0 };
  }
  if (embedInputs && embedInputs.length !== texts.length) {
    throw new Error("embedAllCached: embedInputs length must match texts length");
  }

  const hashes = texts.map((t) => embeddingInputHash(cache.passagePrefix, t));
  const byHash = await lookupCachedEmbeddings(cache.modelKey, hashes);

  // Collect cache misses, deduped by hash so identical strings embed once.
  const missTexts: string[] = [];
  const missHashes: Buffer[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < texts.length; i++) {
    const hex = hashes[i]!.toString("hex");
    if (byHash.has(hex) || seen.has(hex)) continue;
    seen.add(hex);
    missTexts.push((embedInputs ?? texts)[i]!);
    missHashes.push(hashes[i]!);
  }

  let inputTokens = 0;
  let latencyMs = 0;
  if (missTexts.length > 0) {
    const missResult = await embedAll(
      missTexts,
      model,
      cache.passagePrefix,
      telemetryPhase,
      telemetryAttribution,
      options,
    );
    inputTokens = missResult.inputTokens;
    latencyMs = missResult.latencyMs;
    await putCachedEmbeddings(
      cache.modelKey,
      missResult.embeddings.map((embedding, j) => ({
        contentHash: missHashes[j]!,
        embedding,
        dim: embedding.length,
      })),
    );
    for (let j = 0; j < missHashes.length; j++) {
      byHash.set(missHashes[j]!.toString("hex"), missResult.embeddings[j]!);
    }
  }

  const embeddings = texts.map((_, i) => {
    const v = byHash.get(hashes[i]!.toString("hex"));
    if (!v) throw new Error(`embedAllCached: vector missing after embed for index ${i}`);
    return v;
  });

  return { embeddings, inputTokens, latencyMs };
}

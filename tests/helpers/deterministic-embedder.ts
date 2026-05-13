/**
 * Test embedder that produces a deterministic N-dim vector from a sha256
 * hash of the input. Lets us assert identity-preserving behavior (same
 * text → same vector) without hitting any LLM provider.
 *
 * Conforms to `EmbeddingModelV3<string>` from `@ai-sdk/provider`.
 */
import { createHash } from "node:crypto";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";

export function deterministicEmbedder(dim: number, providerName = "test"): EmbeddingModelV3 {
  return {
    specificationVersion: "v3",
    provider: providerName,
    modelId: "deterministic-test-embedder",
    maxEmbeddingsPerCall: 128,
    supportsParallelCalls: true,
    async doEmbed({ values }) {
      const embeddings = values.map((text) => embedOne(text, dim));
      return { embeddings, warnings: [] };
    },
  };
}

function embedOne(text: string, dim: number): number[] {
  // SHA-256 gives us 32 bytes (256 bits). Expand by re-hashing the previous
  // digest until we cover `dim` floats. Each float in [-1, 1].
  const out: number[] = [];
  let seed = Buffer.from(text, "utf8");
  while (out.length < dim) {
    seed = createHash("sha256").update(seed).digest();
    for (let i = 0; i + 4 <= seed.length && out.length < dim; i += 4) {
      const v = seed.readInt32BE(i) / 0x7fffffff;
      out.push(v);
    }
  }
  return out;
}

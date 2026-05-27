import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import { describe, expect, it } from "vitest";

import { embedAll } from "@/lib/indexer/embedding";

function hangingEmbedder(): EmbeddingModelV3 {
  return {
    specificationVersion: "v3",
    provider: "test",
    modelId: "hanging-test-embedder",
    maxEmbeddingsPerCall: 128,
    supportsParallelCalls: true,
    async doEmbed() {
      return new Promise(() => {});
    },
  };
}

function countingEmbedder(dim = 1): EmbeddingModelV3 & { calls: string[][] } {
  const calls: string[][] = [];
  return {
    specificationVersion: "v3",
    provider: "test",
    modelId: "counting-test-embedder",
    maxEmbeddingsPerCall: 128,
    supportsParallelCalls: true,
    calls,
    async doEmbed({ values }) {
      calls.push([...values]);
      return {
        embeddings: values.map((value) => Array.from({ length: dim }, () => value.length)),
        usage: { tokens: values.length },
        warnings: [],
      };
    },
  };
}

describe("embedAll", () => {
  it("embeds in serial batches and preserves embedding order", async () => {
    const embedder = countingEmbedder();

    const result = await embedAll(
      ["a", "bb", "ccc", "dddd", "eeeee"],
      embedder,
      "",
      undefined,
      undefined,
      {
        batchSize: 2,
      },
    );

    expect(embedder.calls).toEqual([["a", "bb"], ["ccc", "dddd"], ["eeeee"]]);
    expect(result.embeddings).toEqual([[1], [2], [3], [4], [5]]);
    expect(result.inputTokens).toBe(5);
  });

  it("rejects on run-level abort even when the provider call never settles", async () => {
    const controller = new AbortController();
    const pending = embedAll(["hello"], hangingEmbedder(), "", undefined, undefined, {
      abortSignal: controller.signal,
      timeoutMs: 10_000,
    });

    setTimeout(() => controller.abort(new Error("operator cancelled")), 10);

    await expect(pending).rejects.toThrow("operator cancelled");
  });

  it("rejects on the hard timeout even when AbortSignal.timeout is ineffective", async () => {
    await expect(
      embedAll(["hello"], hangingEmbedder(), "", undefined, undefined, { timeoutMs: 10 }),
    ).rejects.toThrow("embedMany timed out after 10ms");
  });
});

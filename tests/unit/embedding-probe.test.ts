/**
 * Same-weights probe math (`src/lib/providers/embedding-probe.ts`):
 * cosine similarity, dimension gating, and the pass threshold. The embed
 * step is injected — no DB, no provider.
 */
import { describe, expect, it } from "vitest";

import {
  cosineSimilarity,
  PROBE_MIN_SIMILARITY,
  PROBE_TEXTS,
  probeSameModel,
  type ProbeEmbedFn,
} from "@/lib/providers/embedding-probe";

const DIM = 8;

/** Deterministic unit-ish vector per (salt, index). */
function vec(salt: number, i: number, dim = DIM): number[] {
  return Array.from({ length: dim }, (_, k) => Math.sin(salt * 13.37 + i * 7.7 + k));
}

function embedderFor(perCredential: Record<string, (i: number) => number[]>): ProbeEmbedFn {
  return async (credentialId, _modelName, texts) => {
    const make = perCredential[credentialId];
    if (!make) throw new Error(`unexpected credential ${credentialId}`);
    return texts.map((_, i) => make(i));
  };
}

describe("cosineSimilarity", () => {
  it("is 1 for identical vectors, -1 for opposites, 0 for zero vectors", () => {
    const a = vec(1, 0);
    expect(cosineSimilarity(a, a)).toBeCloseTo(1, 10);
    expect(
      cosineSimilarity(
        a,
        a.map((v) => -v),
      ),
    ).toBeCloseTo(-1, 10);
    expect(cosineSimilarity(a, new Array(DIM).fill(0))).toBe(0);
  });
});

describe("probeSameModel", () => {
  it("passes when both credentials return the same vectors", async () => {
    const embed = embedderFor({ a: (i) => vec(1, i), b: (i) => vec(1, i) });
    const result = await probeSameModel("a", "b", "model-x", "model-x", embed);
    expect(result.pass).toBe(true);
    expect(result.minSimilarity).toBeCloseTo(1, 8);
    expect(result.dimActive).toBe(DIM);
    expect(result.dimStandby).toBe(DIM);
  });

  it("passes tiny quantization-level differences but fails different weights", async () => {
    // Quantization noise: same vector + epsilon.
    const noisy = embedderFor({
      a: (i) => vec(1, i),
      b: (i) => vec(1, i).map((v) => v + 0.001),
    });
    const ok = await probeSameModel("a", "b", "model-x", "model-x", noisy);
    expect(ok.pass).toBe(true);
    expect(ok.minSimilarity!).toBeGreaterThanOrEqual(PROBE_MIN_SIMILARITY);

    // Different weights: unrelated vectors.
    const different = embedderFor({ a: (i) => vec(1, i), b: (i) => vec(99, i) });
    const bad = await probeSameModel("a", "b", "model-x", "model-x", different);
    expect(bad.pass).toBe(false);
    expect(bad.minSimilarity!).toBeLessThan(PROBE_MIN_SIMILARITY);
  });

  it("fails fast on dimension mismatch with a null similarity", async () => {
    const embed = embedderFor({ a: (i) => vec(1, i, 8), b: (i) => vec(1, i, 4) });
    const result = await probeSameModel("a", "b", "model-x", "model-x", embed);
    expect(result.pass).toBe(false);
    expect(result.minSimilarity).toBeNull();
    expect(result.dimActive).toBe(8);
    expect(result.dimStandby).toBe(4);
  });

  it("embeds each side with its own wire id", async () => {
    const calls: Array<{ credentialId: string; modelName: string }> = [];
    const embed: ProbeEmbedFn = async (credentialId, modelName, texts) => {
      calls.push({ credentialId, modelName });
      return texts.map((_, i) => vec(1, i));
    };
    const result = await probeSameModel("a", "b", "bare-name", "org/bare-name", embed);
    expect(result.pass).toBe(true);
    expect(calls).toContainEqual({ credentialId: "a", modelName: "bare-name" });
    expect(calls).toContainEqual({ credentialId: "b", modelName: "org/bare-name" });
  });

  it("probes every fixture text (the min decides)", async () => {
    // Identical except the LAST text, which diverges.
    const embed = embedderFor({
      a: (i) => vec(1, i),
      b: (i) => (i === PROBE_TEXTS.length - 1 ? vec(99, i) : vec(1, i)),
    });
    const result = await probeSameModel("a", "b", "model-x", "model-x", embed);
    expect(result.pass).toBe(false);
  });
});

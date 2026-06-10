import { describe, expect, it } from "vitest";

import { computeCost } from "@/lib/usage/cost";
import type { ModelPricing } from "@/lib/usage/types";

const openaiCompletion: ModelPricing = {
  currency: "USD",
  inputPerMillion: "2.50",
  outputPerMillion: "10.00",
  cachedInputPerMillion: "1.25",
};

const sekCompletion: ModelPricing = {
  currency: "SEK",
  inputPerMillion: "30.00",
  outputPerMillion: "120.00",
};

const openaiEmbedding: ModelPricing = {
  currency: "USD",
  inputPerMillion: "0.02",
};

describe("computeCost — completion (USD)", () => {
  it("computes input/output split correctly", () => {
    const result = computeCost({
      modelKind: "completion",
      tokens: { inputTokens: 1_000_000, outputTokens: 200_000 },
      pricing: openaiCompletion,
    });
    expect(result.currency).toBe("USD");
    expect(result.costInput).toBe("2.50000000");
    expect(result.costOutput).toBe("2.00000000"); // 200k * 10 / 1M
    expect(result.costTotal).toBe("4.50000000");
  });

  it("applies cached-input rate to the cached portion", () => {
    const result = computeCost({
      modelKind: "completion",
      tokens: { inputTokens: 1_000_000, cachedInputTokens: 400_000, outputTokens: 0 },
      pricing: openaiCompletion,
    });
    // 600k * 2.50 + 400k * 1.25 = 1.50 + 0.50 = 2.00
    expect(result.costInput).toBe("2.00000000");
    expect(result.costOutput).toBe("0.00000000");
    expect(result.costTotal).toBe("2.00000000");
  });

  it("falls back to regular input rate when no cached rate is set", () => {
    const pricing: ModelPricing = {
      currency: "USD",
      inputPerMillion: "2.50",
      outputPerMillion: "10.00",
      cachedInputPerMillion: null,
    };
    const result = computeCost({
      modelKind: "completion",
      tokens: { inputTokens: 1_000_000, cachedInputTokens: 400_000 },
      pricing,
    });
    // cached tokens billed at regular rate → full 1M * 2.50
    expect(result.costInput).toBe("2.50000000");
  });

  it("handles tiny token counts with sub-cent precision", () => {
    const result = computeCost({
      modelKind: "completion",
      tokens: { inputTokens: 13, outputTokens: 7 },
      pricing: openaiCompletion,
    });
    // 13 * 2.50 / 1M = 0.0000325 → padded to 8 dp
    expect(result.costInput).toBe("0.00003250");
    // 7 * 10 / 1M = 0.00007
    expect(result.costOutput).toBe("0.00007000");
    expect(result.costTotal).toBe("0.00010250");
  });
});

describe("computeCost — completion (SEK)", () => {
  it("carries SEK currency through the row", () => {
    const result = computeCost({
      modelKind: "completion",
      tokens: { inputTokens: 1_000_000, outputTokens: 500_000 },
      pricing: sekCompletion,
    });
    expect(result.currency).toBe("SEK");
    expect(result.costInput).toBe("30.00000000");
    expect(result.costOutput).toBe("60.00000000");
    expect(result.costTotal).toBe("90.00000000");
  });
});

describe("computeCost — embedding", () => {
  it("only bills input; output is always NULL", () => {
    const result = computeCost({
      modelKind: "embedding",
      tokens: { inputTokens: 5_000_000 },
      pricing: openaiEmbedding,
    });
    expect(result.currency).toBe("USD");
    expect(result.costInput).toBe("0.10000000");
    expect(result.costOutput).toBeNull();
    expect(result.costTotal).toBe("0.10000000");
  });

  it("ignores stray outputTokens reported by the SDK", () => {
    const result = computeCost({
      modelKind: "embedding",
      tokens: { inputTokens: 1_000_000, outputTokens: 999 },
      pricing: openaiEmbedding,
    });
    expect(result.costOutput).toBeNull();
    expect(result.costTotal).toBe("0.02000000");
  });
});

describe("computeCost — transcription", () => {
  const whisperPerMinute: ModelPricing = { currency: "EUR", pricePerMinute: "0.00300000" };

  it("bills per minute of audio from audioSeconds", () => {
    // 0.003 EUR/min over 600s (10 min) = 0.03 EUR.
    const result = computeCost({
      modelKind: "transcription",
      tokens: {},
      pricing: whisperPerMinute,
      audioSeconds: 600,
    });
    expect(result.currency).toBe("EUR");
    expect(result.costInput).toBe("0.03000000");
    expect(result.costTotal).toBe("0.03000000");
    expect(result.costOutput).toBeNull();
  });

  it("is zero for zero-length audio", () => {
    const result = computeCost({
      modelKind: "transcription",
      tokens: {},
      pricing: whisperPerMinute,
      audioSeconds: 0,
    });
    expect(result.costTotal).toBe("0.00000000");
  });

  it("returns all-NULL when the transcription model is unpriced", () => {
    const result = computeCost({
      modelKind: "transcription",
      tokens: {},
      pricing: null,
      audioSeconds: 600,
    });
    expect(result.currency).toBeNull();
    expect(result.costTotal).toBeNull();
  });
});

describe("computeCost — null-price safety", () => {
  it("returns all-NULL when the model row is unpriced", () => {
    const result = computeCost({
      modelKind: "completion",
      tokens: { inputTokens: 1000, outputTokens: 500 },
      pricing: null,
    });
    expect(result.currency).toBeNull();
    expect(result.costInput).toBeNull();
    expect(result.costOutput).toBeNull();
    expect(result.costTotal).toBeNull();
  });

  it("returns all-NULL when a completion row lacks an outputPerMillion (defensive)", () => {
    // Simulates a malformed row that somehow bypassed the DB CHECK.
    const malformed: ModelPricing = {
      currency: "USD",
      inputPerMillion: "1.00",
      outputPerMillion: null,
    };
    const result = computeCost({
      modelKind: "completion",
      tokens: { inputTokens: 1000, outputTokens: 500 },
      pricing: malformed,
    });
    expect(result.currency).toBeNull();
    expect(result.costTotal).toBeNull();
  });
});

describe("computeCost — currency-consistency invariant", () => {
  it("currency and total are both NULL or both set, in every branch", () => {
    const branches = [
      computeCost({ modelKind: "completion", tokens: {}, pricing: null }),
      computeCost({
        modelKind: "completion",
        tokens: { inputTokens: 1, outputTokens: 1 },
        pricing: openaiCompletion,
      }),
      computeCost({
        modelKind: "embedding",
        tokens: { inputTokens: 1 },
        pricing: openaiEmbedding,
      }),
      computeCost({
        modelKind: "embedding",
        tokens: { inputTokens: 1 },
        pricing: null,
      }),
    ];
    for (const r of branches) {
      expect((r.costTotal === null) === (r.currency === null)).toBe(true);
    }
  });
});

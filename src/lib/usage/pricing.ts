/**
 * Pricing helpers — translate raw DB row shapes into the `ModelPricing`
 * value the recorder consumes. Pure functions; no I/O. Co-located with
 * the rest of the usage module so call sites import from one place.
 */
import type { ModelPricing } from "./types";

type EmbeddingPricingColumns = {
  pricingCurrency: string | null;
  inputPricePerMillion: string | null;
};

type CompletionPricingColumns = {
  pricingCurrency: string | null;
  inputPricePerMillion: string | null;
  outputPricePerMillion: string | null;
  cachedInputPricePerMillion: string | null;
};

/**
 * Embedding rows are input-billed only. Returns null when the row is
 * unpriced (DB CHECK guarantees both columns are NULL together).
 */
export function rowToEmbeddingPricing(row: EmbeddingPricingColumns): ModelPricing {
  if (row.pricingCurrency == null || row.inputPricePerMillion == null) {
    return null;
  }
  return {
    currency: row.pricingCurrency,
    inputPerMillion: row.inputPricePerMillion,
  };
}

type RerankPricingColumns = {
  pricingCurrency: string | null;
  inputPricePerMillion: string | null;
};

/**
 * Rerank rows are input-billed per million tokens, like embeddings (a reranker
 * generates no output; token counts come from the provider's `/rerank` `usage`
 * block). Returns null when unpriced (DB CHECK guarantees both columns are NULL
 * together).
 */
export function rowToRerankPricing(row: RerankPricingColumns): ModelPricing {
  if (row.pricingCurrency == null || row.inputPricePerMillion == null) {
    return null;
  }
  return {
    currency: row.pricingCurrency,
    inputPerMillion: row.inputPricePerMillion,
  };
}

type TranscriptionPricingColumns = {
  pricingCurrency: string | null;
  pricePerMinute: string | null;
};

/**
 * Transcription rows are billed per minute of audio (not per token). Returns
 * null when unpriced (DB CHECK guarantees both columns are NULL together).
 */
export function rowToTranscriptionPricing(row: TranscriptionPricingColumns): ModelPricing {
  if (row.pricingCurrency == null || row.pricePerMinute == null) {
    return null;
  }
  return {
    currency: row.pricingCurrency,
    pricePerMinute: row.pricePerMinute,
  };
}

/**
 * Deterministic dry-run quote for transcribing one audio file: probed duration
 * × the model's per-minute rate. Unlike the history-based `estimate_cost`
 * heuristics this is exact (modulo provider rounding). `basis` says what the
 * number means — or exactly why there isn't one — so clients can render
 * "≈0.02 EUR" / "already transcribed (0)" / "length unknown" / "model has no
 * price registered" instead of an opaque null.
 */
export type TranscriptionCostEstimate = {
  amount: number | null;
  currency: string | null;
  basis: "quote" | "already_transcribed" | "unknown_duration" | "unpriced_model";
};

export function estimateTranscriptionCost(
  durationSeconds: number | null | undefined,
  pricing: ModelPricing,
  opts: { transcribed?: boolean } = {},
): TranscriptionCostEstimate {
  if (opts.transcribed) {
    // Sunk cost — reading the transcript via get_transcript is free.
    return { amount: 0, currency: pricing?.currency ?? null, basis: "already_transcribed" };
  }
  if (pricing == null || pricing.pricePerMinute == null) {
    return { amount: null, currency: null, basis: "unpriced_model" };
  }
  if (durationSeconds == null) {
    return { amount: null, currency: pricing.currency, basis: "unknown_duration" };
  }
  const amount = (durationSeconds / 60) * Number(pricing.pricePerMinute);
  return Number.isFinite(amount)
    ? { amount, currency: pricing.currency, basis: "quote" }
    : { amount: null, currency: pricing.currency, basis: "unpriced_model" };
}

/**
 * Completion rows require currency + input + output set together.
 * `cachedInputPerMillion` is independently optional.
 */
export function rowToCompletionPricing(row: CompletionPricingColumns): ModelPricing {
  if (
    row.pricingCurrency == null ||
    row.inputPricePerMillion == null ||
    row.outputPricePerMillion == null
  ) {
    return null;
  }
  return {
    currency: row.pricingCurrency,
    inputPerMillion: row.inputPricePerMillion,
    outputPerMillion: row.outputPricePerMillion,
    cachedInputPerMillion: row.cachedInputPricePerMillion,
  };
}

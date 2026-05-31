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

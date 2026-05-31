import type { ComputedCost, ModelKind, ModelPricing, UsageTokens } from "./types";

/**
 * Compute the cost of one LLM call in the model's native currency.
 *
 * Asymmetry, by provider rules:
 *   - Embeddings: input-billed only. `outputCost` is always null.
 *   - Completions: input + output, with an optional cached-input rate.
 *     When `cachedInputTokens` and `cachedInputPerMillion` are both
 *     set, the cached portion is billed at the cached rate and the
 *     remaining (input − cached) at the regular input rate. If the
 *     model row has no cached-input rate, cached tokens are billed
 *     at the regular input rate (the provider charged us the full
 *     amount; absence of operator-entered cached pricing just means
 *     the operator hasn't subdivided the rate in Ladan).
 *
 * Pricing == null OR any required price column NULL → the entire
 * cost block is NULL (currency too) so the DB CHECK is satisfied.
 * Token counts are recorded regardless.
 *
 * All arithmetic is done in cents-per-million using bigint to avoid
 * float drift. Inputs are decimal strings (numeric(18,8) from
 * postgres-js); outputs are decimal strings with up to 8 fractional
 * digits to match the column type.
 */
export function computeCost(input: {
  modelKind: ModelKind;
  tokens: UsageTokens;
  pricing: ModelPricing;
  /** Seconds of audio — required (and only used) for `modelKind === "transcription"`. */
  audioSeconds?: number | null;
}): ComputedCost {
  const { modelKind, tokens, pricing } = input;

  if (pricing === null) {
    return { currency: null, costInput: null, costOutput: null, costTotal: null };
  }

  // Transcription: billed per minute of audio, not per token. Output is
  // meaningless (stays NULL). The cost lands in `costInput` so existing
  // per-currency rollups (which sum costTotal) keep working unchanged.
  if (modelKind === "transcription") {
    if (pricing.pricePerMinute == null) {
      return { currency: null, costInput: null, costOutput: null, costTotal: null };
    }
    const seconds = nonNegativeInt(input.audioSeconds);
    const costInput = formatDecimal(costForSeconds(seconds, pricing.pricePerMinute));
    return {
      currency: pricing.currency,
      costInput,
      costOutput: null,
      costTotal: costInput,
    };
  }

  const inputTokens = nonNegativeInt(tokens.inputTokens);
  const outputTokens = nonNegativeInt(tokens.outputTokens);
  const cachedInputTokens = nonNegativeInt(tokens.cachedInputTokens);

  // Rerank + embedding: input-billed per million tokens, output meaningless
  // (stays NULL). A reranker generates no output; its token count comes from
  // the provider's `/rerank` usage block (the rerank service passes pricing
  // only when the provider reported tokens, so an unpriced/usage-less call
  // lands in the `pricing === null` branch above).
  if (modelKind === "rerank" || modelKind === "embedding") {
    if (pricing.inputPerMillion == null) {
      return { currency: null, costInput: null, costOutput: null, costTotal: null };
    }
    const costInput = costFor(inputTokens, pricing.inputPerMillion);
    return {
      currency: pricing.currency,
      costInput,
      costOutput: null,
      costTotal: costInput,
    };
  }

  // Completion: requires both input and output rates set together
  // (the DB CHECK on completion_model enforces this — re-asserting
  // defensively here so unit-test fixtures can't trip silently).
  if (pricing.inputPerMillion == null || pricing.outputPerMillion == null) {
    return { currency: null, costInput: null, costOutput: null, costTotal: null };
  }

  let costInput: string;
  if (cachedInputTokens > 0 && pricing.cachedInputPerMillion != null) {
    const regularPortion = Math.max(0, inputTokens - cachedInputTokens);
    const regularCost = costForExact(regularPortion, pricing.inputPerMillion);
    const cachedCost = costForExact(cachedInputTokens, pricing.cachedInputPerMillion);
    costInput = formatDecimal(regularCost + cachedCost);
  } else {
    costInput = costFor(inputTokens, pricing.inputPerMillion);
  }

  const costOutput = costFor(outputTokens, pricing.outputPerMillion);
  const costTotal = formatDecimal(parseScaled(costInput) + parseScaled(costOutput));

  return {
    currency: pricing.currency,
    costInput,
    costOutput,
    costTotal,
  };
}

// ---------------------------------------------------------------------------
// Internals
// ---------------------------------------------------------------------------

/**
 * Scaling factor: numeric(18, 8) → 10^8 unit fraction. All bigint
 * arithmetic happens in this unit so multiplications stay exact.
 */
const SCALE = 8;

function nonNegativeInt(n: number | undefined | null): number {
  if (n == null || !Number.isFinite(n) || n < 0) return 0;
  return Math.floor(n);
}

/**
 * Convenience wrapper around `costForExact` that formats to decimal.
 */
function costFor(tokens: number, pricePerMillion: string): string {
  return formatDecimal(costForExact(tokens, pricePerMillion));
}

/**
 * Compute `tokens × price ÷ 1_000_000` exactly in bigint units of 10^-SCALE.
 * `pricePerMillion` is a decimal string from numeric(18,8) — we don't trust
 * Number(price) because it would lose precision on the long-tail rates.
 */
function costForExact(tokens: number, pricePerMillion: string): bigint {
  if (tokens === 0) return 0n;
  const priceScaled = parseScaled(pricePerMillion); // price × 10^SCALE
  // (tokens × priceScaled) ÷ 1_000_000 → still in 10^-SCALE units.
  return (BigInt(tokens) * priceScaled) / 1_000_000n;
}

/**
 * Compute `seconds ÷ 60 × pricePerMinute` exactly in bigint units of 10^-SCALE.
 * `pricePerMinute` is a decimal string from numeric(18,8); the division by 60
 * is integer-floored at the 10^-SCALE resolution (sub-femto-cent rounding,
 * irrelevant for billing).
 */
function costForSeconds(seconds: number, pricePerMinute: string): bigint {
  if (seconds === 0) return 0n;
  const priceScaled = parseScaled(pricePerMinute); // price × 10^SCALE
  return (BigInt(seconds) * priceScaled) / 60n;
}

/**
 * Parse a decimal string like "0.00125000" into a bigint scaled by 10^SCALE.
 * Tolerant of trailing zeros / missing fractional part / negative sign.
 */
function parseScaled(s: string): bigint {
  const trimmed = s.trim();
  const negative = trimmed.startsWith("-");
  const body = negative ? trimmed.slice(1) : trimmed;
  const [intPart, fracPartRaw = ""] = body.split(".");
  const fracPart = (fracPartRaw + "0".repeat(SCALE)).slice(0, SCALE);
  const combined = `${intPart}${fracPart}`.replace(/^0+(?=\d)/, "");
  const v = BigInt(combined === "" ? "0" : combined);
  return negative ? -v : v;
}

/**
 * Format a bigint in units of 10^-SCALE back to a decimal string with
 * exactly SCALE fractional digits. Always returns a non-empty string,
 * suitable for postgres-js numeric column inserts.
 */
function formatDecimal(v: bigint): string {
  const negative = v < 0n;
  const abs = negative ? -v : v;
  const s = abs.toString().padStart(SCALE + 1, "0");
  const intPart = s.slice(0, s.length - SCALE);
  const fracPart = s.slice(s.length - SCALE);
  return `${negative ? "-" : ""}${intPart}.${fracPart}`;
}

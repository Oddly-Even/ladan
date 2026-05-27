/**
 * Embed N chunk texts via the Vercel AI SDK. The actual model + provider is
 * resolved per CrawlRun (a Collection pins one EmbeddingModel; the model
 * references a ProviderCredential which we decrypt at call time).
 *
 * `passagePrefix` matters: e5, nomic-embed-text, Snowflake Arctic etc.
 * require a specific prefix on document text to score correctly. Without
 * it, retrieval quality silently collapses. Stored on `embedding_model`,
 * read at the call site, prepended to every chunk here.
 *
 * In tests, callers pass a custom `embeddingModel` (e.g., a
 * `tests/helpers/deterministic-embedder.ts` stub) so we never hit the wire.
 *
 * Returns both the embeddings and the SDK's `usage.tokens` so callers can
 * record a `usage_event` row. Token count is 0 for empty inputs.
 */
import { embedMany, type EmbeddingModel } from "ai";

import { usageMetadata } from "@/lib/usage/telemetry";
import type { CallPhase, UsageAttribution } from "@/lib/usage/types";

export type EmbedAllResult = {
  embeddings: number[][];
  /** AI SDK's `result.usage.tokens` (sum of all input tokens across the batch). */
  inputTokens: number;
  /** Wall-clock latency of the embedMany call, measured here. */
  latencyMs: number;
};

export async function embedAll(
  texts: string[],
  model: EmbeddingModel,
  passagePrefix = "",
  telemetryPhase?: CallPhase,
  telemetryAttribution?: Omit<UsageAttribution, "phase">,
): Promise<EmbedAllResult> {
  if (texts.length === 0) {
    return { embeddings: [], inputTokens: 0, latencyMs: 0 };
  }
  const values = passagePrefix ? texts.map((t) => `${passagePrefix}${t}`) : texts;
  const startedAt = Date.now();
  const result = await embedMany({
    model,
    values,
    abortSignal: AbortSignal.timeout(10_000),
    // AI SDK's built-in OTel emission. Phase 1 = noop; Phase 2 lights up.
    ...(telemetryPhase
      ? {
          experimental_telemetry: {
            isEnabled: true,
            functionId: telemetryPhase,
            metadata: usageMetadata({ ...(telemetryAttribution ?? {}), phase: telemetryPhase }),
          },
        }
      : {}),
  });
  return {
    embeddings: result.embeddings,
    inputTokens: result.usage?.tokens ?? 0,
    latencyMs: Date.now() - startedAt,
  };
}

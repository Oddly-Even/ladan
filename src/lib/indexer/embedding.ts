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

const DEFAULT_EMBED_BATCH_SIZE = 8;
const DEFAULT_EMBED_TIMEOUT_MS = 30_000;

export type EmbedAllResult = {
  embeddings: number[][];
  /** AI SDK's `result.usage.tokens` (sum of all input tokens across the batch). */
  inputTokens: number;
  /** Wall-clock latency of the embedMany call, measured here. */
  latencyMs: number;
};

export type EmbedAllOptions = {
  /** Run-level cancellation signal. Raced in-process because Bun fetch may ignore aborts. */
  abortSignal?: AbortSignal;
  /** Hard wall-clock cap for a single embedMany call. */
  timeoutMs?: number;
  /** Maximum chunks to send in one provider request. */
  batchSize?: number;
  /** Optional progress hook called before and after each provider request. */
  onBatch?: (event: EmbedBatchProgressEvent) => void;
};

export type EmbedBatchProgressEvent = {
  index: number;
  total: number;
  size: number;
  status: "start" | "done";
  latencyMs?: number;
};

export async function embedAll(
  texts: string[],
  model: EmbeddingModel,
  passagePrefix = "",
  telemetryPhase?: CallPhase,
  telemetryAttribution?: Omit<UsageAttribution, "phase">,
  options: EmbedAllOptions = {},
): Promise<EmbedAllResult> {
  if (texts.length === 0) {
    return { embeddings: [], inputTokens: 0, latencyMs: 0 };
  }
  throwIfAborted(options.abortSignal);
  const values = passagePrefix ? texts.map((t) => `${passagePrefix}${t}`) : texts;
  const startedAt = Date.now();
  const timeout = options.timeoutMs ?? DEFAULT_EMBED_TIMEOUT_MS;
  const batchSize = options.batchSize ?? DEFAULT_EMBED_BATCH_SIZE;
  const embeddings: number[][] = [];
  let inputTokens = 0;

  const batches = splitArray(values, batchSize);
  for (let index = 0; index < batches.length; index += 1) {
    const batch = batches[index]!;
    throwIfAborted(options.abortSignal);
    options.onBatch?.({
      index: index + 1,
      total: batches.length,
      size: batch.length,
      status: "start",
    });
    const batchStartedAt = Date.now();
    const result = await embedBatch({
      values: batch,
      model,
      timeout,
      abortSignal: options.abortSignal,
      telemetryPhase,
      telemetryAttribution,
    });
    options.onBatch?.({
      index: index + 1,
      total: batches.length,
      size: batch.length,
      status: "done",
      latencyMs: Date.now() - batchStartedAt,
    });
    embeddings.push(...result.embeddings);
    inputTokens += result.usage?.tokens ?? 0;
  }

  return {
    embeddings,
    inputTokens,
    latencyMs: Date.now() - startedAt,
  };
}

async function embedBatch({
  values,
  model,
  timeout,
  abortSignal: runAbortSignal,
  telemetryPhase,
  telemetryAttribution,
}: {
  values: string[];
  model: EmbeddingModel;
  timeout: number;
  abortSignal?: AbortSignal;
  telemetryPhase?: CallPhase;
  telemetryAttribution?: Omit<UsageAttribution, "phase">;
}) {
  const timeoutController = new AbortController();
  const abortSignal = composeAbortSignals(
    [runAbortSignal, timeoutController.signal].filter((s): s is AbortSignal => Boolean(s)),
  );
  let timeoutId: ReturnType<typeof setTimeout> | undefined;
  const abortRace = rejectOnAbort(abortSignal);
  try {
    const timeoutPromise = new Promise<never>((_, reject) => {
      timeoutId = setTimeout(() => {
        const error = new Error(`embedMany timed out after ${timeout}ms`);
        error.name = "TimeoutError";
        timeoutController.abort(error);
        reject(error);
      }, timeout);
    });
    const result = await Promise.race([
      embedMany({
        model,
        values,
        maxRetries: 0,
        maxParallelCalls: 1,
        abortSignal,
        // AI SDK's built-in OTel emission. Phase 1 = noop; Phase 2 lights up.
        ...(telemetryPhase
          ? {
              experimental_telemetry: {
                isEnabled: true,
                functionId: telemetryPhase,
                metadata: usageMetadata({
                  ...(telemetryAttribution ?? {}),
                  phase: telemetryPhase,
                }),
              },
            }
          : {}),
      }),
      timeoutPromise,
      abortRace.promise,
    ]);
    return result;
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
    abortRace.cleanup();
  }
}

function splitArray<T>(values: T[], batchSize: number): T[][] {
  const size = Math.max(1, Math.floor(batchSize));
  const batches: T[][] = [];
  for (let i = 0; i < values.length; i += size) {
    batches.push(values.slice(i, i + size));
  }
  return batches;
}

function composeAbortSignals(signals: AbortSignal[]): AbortSignal | undefined {
  if (signals.length === 0) return undefined;
  if (signals.length === 1) return signals[0];
  if (typeof AbortSignal.any === "function") return AbortSignal.any(signals);

  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      return controller.signal;
    }
    signal.addEventListener("abort", () => controller.abort(signal.reason), { once: true });
  }
  return controller.signal;
}

function rejectOnAbort(signal: AbortSignal | undefined): {
  promise: Promise<never>;
  cleanup: () => void;
} {
  let cleanup = () => {};
  const promise = new Promise<never>((_, reject) => {
    if (!signal) return;
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    const listener = () => reject(abortError(signal));
    cleanup = () => signal.removeEventListener("abort", listener);
    signal.addEventListener("abort", listener, { once: true });
  });
  return { promise, cleanup };
}

function throwIfAborted(signal: AbortSignal | undefined) {
  if (signal?.aborted) {
    throw abortError(signal);
  }
}

function abortError(signal: AbortSignal): Error {
  if (signal.reason instanceof Error) return signal.reason;
  const error = new Error(typeof signal.reason === "string" ? signal.reason : "Embedding aborted");
  error.name = "AbortError";
  return error;
}

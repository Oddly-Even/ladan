/**
 * Single entry point for writing a `usage_event` row.
 *
 * Inputs come from the AI SDK call site:
 *   - `kind` / `provider` / `modelId` / `modelKind` / `modelName` identify
 *     the call.
 *   - `tokens` is the SDK's `result.usage` object, normalized.
 *   - `attribution` is threaded down from the outermost entry point
 *     (HTTP route or worker processor).
 *   - `pricing` is the resolved pricing block (caller's job — they
 *     already loaded the model row to construct the AI SDK model).
 *
 * Side effects:
 *   1. Compute cost in the model's native currency (NULL if unpriced).
 *   2. INSERT one row into `usage_event`.
 *   3. Best-effort: if any OTel tracer is registered, stamp the
 *      standard `gen_ai.*` + `ladan.*` attributes onto the active span.
 *      In Phase 1 no SDK is registered → these are no-ops.
 *
 * Failure mode: fail-OPEN. The LLM call has already happened — billing
 * loss is regrettable but must not turn a successful answer into an
 * error for the user. Failures land in `logger.error` so they surface
 * in monitoring (and become alertable the moment Phase 2 wires log
 * shipping).
 */
import { trace } from "@opentelemetry/api";
import { db } from "@/lib/db/client";
import { usageEvent } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import { computeCost } from "./cost";
import { noteSpend } from "./cost-caps";
import type { ModelKind, ModelPricing, ProviderKind, UsageAttribution, UsageTokens } from "./types";

const log = logger.child({ component: "usage-recorder" });

export type RecordLlmUsageInput = {
  kind: "embed" | "complete" | "rerank" | "transcribe";
  provider: ProviderKind;
  modelKind: ModelKind;
  modelId: string | null;
  modelName: string;
  pricing: ModelPricing;
  tokens: UsageTokens;
  /** Seconds of audio — required for `kind === "transcribe"`, ignored otherwise. */
  audioSeconds?: number | null;
  latencyMs: number;
  attribution: UsageAttribution;
  /** Set when the LLM call itself errored. Tokens may still have been billed. */
  error?: string | null;
};

export async function recordLlmUsage(input: RecordLlmUsageInput): Promise<void> {
  try {
    const tokens = normalizeUsageTokens(input.tokens);
    const cost = computeCost({
      modelKind: input.modelKind,
      tokens,
      pricing: input.pricing,
      audioSeconds: input.audioSeconds,
    });

    const span = trace.getActiveSpan();
    const spanCtx = span?.spanContext();
    const traceId = spanCtx?.traceId && spanCtx.traceId !== "0".repeat(32) ? spanCtx.traceId : null;
    const spanId = spanCtx?.spanId && spanCtx.spanId !== "0".repeat(16) ? spanCtx.spanId : null;

    // Stamp standard + ladan-prefixed attributes on the active span so that
    // when Phase 2 wires an OTel exporter, these light up automatically.
    // No-op when `span` is the noop span (Phase 1 default).
    if (span) {
      span.setAttribute("gen_ai.system", input.provider);
      span.setAttribute("gen_ai.request.model", input.modelName);
      span.setAttribute(
        "gen_ai.operation.name",
        input.modelKind === "embedding"
          ? "embed"
          : input.modelKind === "rerank"
            ? "rerank"
            : input.modelKind === "transcription"
              ? "transcribe"
              : "chat",
      );
      if (input.audioSeconds != null) {
        span.setAttribute("ladan.audio_seconds", input.audioSeconds);
      }
      if (tokens.inputTokens != null) {
        span.setAttribute("gen_ai.usage.input_tokens", tokens.inputTokens);
      }
      if (tokens.outputTokens != null) {
        span.setAttribute("gen_ai.usage.output_tokens", tokens.outputTokens);
      }
      if (tokens.cachedInputTokens != null) {
        span.setAttribute("gen_ai.usage.cached_input_tokens", tokens.cachedInputTokens);
      }
      span.setAttribute("ladan.call_phase", input.attribution.phase);
      if (input.attribution.mcpServerId)
        span.setAttribute("ladan.mcp_server_id", input.attribution.mcpServerId);
      if (input.attribution.mcpSessionId)
        span.setAttribute("ladan.mcp_session_id", input.attribution.mcpSessionId);
      if (input.attribution.collectionId)
        span.setAttribute("ladan.collection_id", input.attribution.collectionId);
      if (input.attribution.uploadedFileId)
        span.setAttribute("ladan.uploaded_file_id", input.attribution.uploadedFileId);
      if (input.attribution.crawlRunId)
        span.setAttribute("ladan.crawl_run_id", input.attribution.crawlRunId);
      if (input.attribution.evalRunId)
        span.setAttribute("ladan.eval_run_id", input.attribution.evalRunId);
      if (input.attribution.apiKeyId)
        span.setAttribute("ladan.api_key_id", input.attribution.apiKeyId);
      if (cost.currency) span.setAttribute("ladan.cost.currency", cost.currency);
      if (cost.costInput) span.setAttribute("ladan.cost.input", cost.costInput);
      if (cost.costOutput) span.setAttribute("ladan.cost.output", cost.costOutput);
      if (cost.costTotal) span.setAttribute("ladan.cost.total", cost.costTotal);
    }

    await db.insert(usageEvent).values({
      kind: input.kind,
      provider: input.provider,
      modelKind: input.modelKind,
      modelId: input.modelId,
      modelName: input.modelName,
      inputTokens: tokens.inputTokens ?? 0,
      // Only completions carry output tokens; embed + rerank leave it NULL.
      outputTokens: input.kind === "complete" ? (tokens.outputTokens ?? null) : null,
      cachedInputTokens: tokens.cachedInputTokens ?? null,
      reasoningTokens: tokens.reasoningTokens ?? null,
      audioSeconds: input.kind === "transcribe" ? (input.audioSeconds ?? null) : null,
      costCurrency: cost.currency,
      costInput: cost.costInput,
      // The DB CHECK allows a non-NULL output cost only for kind='complete'.
      costOutput: input.kind === "complete" ? cost.costOutput : null,
      costTotal: cost.costTotal,
      latencyMs: input.latencyMs,
      callPhase: input.attribution.phase,
      mcpServerId: input.attribution.mcpServerId ?? null,
      mcpSessionId: input.attribution.mcpSessionId ?? null,
      toolName: input.attribution.toolName ?? null,
      collectionId: input.attribution.collectionId ?? null,
      uploadedFileId: input.attribution.uploadedFileId ?? null,
      crawlRunId: input.attribution.crawlRunId ?? null,
      evalRunId: input.attribution.evalRunId ?? null,
      departmentId: input.attribution.departmentId ?? null,
      apiKeyId: input.attribution.apiKeyId ?? null,
      traceId,
      spanId,
      error: input.error ?? null,
    });

    // Bump the cost-cap module's warm spend cache so a high-volume batch
    // trips its cap within the cache TTL instead of one refresh late.
    noteSpend(input.modelKind, cost.currency, cost.costTotal, input.attribution.phase);
  } catch (err) {
    // Fail-open: never let billing bookkeeping fail the user's request.
    log.error(
      {
        err: err instanceof Error ? err.message : String(err),
        phase: input.attribution.phase,
        modelName: input.modelName,
      },
      "failed to record usage_event",
    );
  }
}

function normalizeUsageTokens(tokens: UsageTokens): UsageTokens {
  return {
    inputTokens: normalizeToken(tokens.inputTokens),
    outputTokens: normalizeToken(tokens.outputTokens),
    cachedInputTokens: normalizeToken(tokens.cachedInputTokens),
    reasoningTokens: normalizeToken(tokens.reasoningTokens),
  };
}

function normalizeToken(value: number | undefined): number | undefined {
  if (value == null || !Number.isFinite(value) || value < 0) return undefined;
  return Math.floor(value);
}

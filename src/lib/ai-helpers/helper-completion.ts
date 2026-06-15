/**
 * Shared scaffolding for the deployment-wide "helper" completion model — the
 * small model operators configure to draft text in the admin UI (tool
 * descriptions, server descriptions, …). Centralizes the model resolution,
 * the abort-based timeout, telemetry, and usage recording so each generator
 * only has to build a system/user prompt and sanitize the result.
 */
import { generateObject, generateText } from "ai";
import type { z } from "zod";
import type { LanguageModelV3 } from "@ai-sdk/provider";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { chatModelForCredential, resolveCompletionModel } from "@/lib/llm/chat-model";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { llmTelemetry } from "@/lib/usage/telemetry";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import type { UsageAttribution } from "@/lib/usage/types";
import type { FeatureKey } from "@/lib/usage/features";
import { assertFeatureEnabled } from "@/lib/usage/feature-settings";
import { assertFeatureCapAllows } from "@/lib/usage/cost-caps";

/** Free-text drafts (tool/server/audience descriptions) are short and fast. */
const HELPER_TEXT_TIMEOUT_MS = 45_000;
/**
 * Structured (generateObject) helpers share the same small input but do far
 * heavier work: schema-constrained JSON decoding of up to a few thousand
 * tokens. On a small/slow operator-configured helper model that constrained
 * decode legitimately runs past 45s, so the object path gets a longer hard
 * deadline than the text drafts. (The input is tiny — ~1.5K tokens — so this is
 * a decode-latency ceiling, not a payload problem.)
 */
const HELPER_OBJECT_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 220;
/** Structured (generateObject) helpers emit JSON, so they need more headroom. */
const DEFAULT_OBJECT_MAX_OUTPUT_TOKENS = 2000;
const DEFAULT_TEMPERATURE = 0.2;

export class HelperCompletionError extends Error {
  constructor(
    public readonly reason: "timeout" | "provider_error",
    options?: ErrorOptions,
  ) {
    super(
      reason === "timeout" ? "Helper completion timed out" : "Helper completion failed",
      options,
    );
    this.name = "HelperCompletionError";
  }
}

export type HelperCompletionDeps = {
  buildChatModel?: (providerCredentialId: string, modelName: string) => Promise<LanguageModelV3>;
};

export type HelperCompletionInput = {
  /** `completion_model` id of the resolved deployment helper model. */
  helperModelId: string;
  system: string;
  prompt: string;
  attribution: UsageAttribution;
  /**
   * The feature this call belongs to — gates it on the feature toggle and the
   * feature-scoped cost cap. `operator-assist` for the ✨ drafts / space-setup /
   * gap-remediation; `insights` for gap-cluster labeling.
   */
  featureKey: FeatureKey;
  maxOutputTokens?: number;
  temperature?: number;
  /** Override the hard abort deadline (ms). Defaults to {@link HELPER_TEXT_TIMEOUT_MS}. */
  timeoutMs?: number;
};

/**
 * Run a single helper-model completion with a hard timeout, recording usage
 * under the supplied attribution. Throws {@link HelperCompletionError} on
 * timeout / provider failure. Callers resolve the helper model first (so they
 * own the "no helper configured" early-return) and pass its id here.
 */
export async function runHelperCompletion(
  input: HelperCompletionInput,
  deps: HelperCompletionDeps = {},
): Promise<{ text: string; modelId: string; generatedAt: string }> {
  await assertFeatureEnabled(input.featureKey);
  await assertFeatureCapAllows(input.featureKey);
  const resolved = await resolveCompletionModel(input.helperModelId);
  const chatModel = deps.buildChatModel
    ? await deps.buildChatModel(resolved.providerCredentialId, resolved.modelName)
    : await buildDefaultChatModel(resolved.providerCredentialId, resolved.modelName);

  return withLlmSpan(input.attribution.phase, async () => {
    const startedAt = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), input.timeoutMs ?? HELPER_TEXT_TIMEOUT_MS);
    const result = await generateText({
      model: chatModel,
      system: input.system,
      prompt: input.prompt,
      temperature: input.temperature ?? DEFAULT_TEMPERATURE,
      maxOutputTokens: input.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
      abortSignal: controller.signal,
      experimental_telemetry: llmTelemetry(input.attribution.phase, input.attribution),
    })
      .catch((err: unknown) => {
        throw new HelperCompletionError(
          controller.signal.aborted || isAbortError(err) ? "timeout" : "provider_error",
          { cause: err },
        );
      })
      .finally(() => clearTimeout(timeout));
    const latencyMs = Date.now() - startedAt;
    await recordLlmUsage({
      kind: "complete",
      provider: resolved.providerKind,
      modelKind: "completion",
      modelId: resolved.completionModelId,
      modelName: resolved.modelName,
      pricing: resolved.pricing,
      tokens: {
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        cachedInputTokens: result.usage.inputTokenDetails?.cacheReadTokens,
        reasoningTokens: result.usage.outputTokenDetails?.reasoningTokens,
      },
      latencyMs,
      attribution: input.attribution,
    });

    return {
      text: result.text,
      modelId: resolved.completionModelId,
      generatedAt: new Date().toISOString(),
    };
  });
}

export type HelperObjectInput<S extends z.ZodTypeAny> = {
  /** `completion_model` id of the resolved deployment helper model. */
  helperModelId: string;
  /** Zod schema the model output must conform to (AI SDK structured output). */
  schema: S;
  system: string;
  prompt: string;
  attribution: UsageAttribution;
  /** See {@link HelperCompletionInput.featureKey}. */
  featureKey: FeatureKey;
  maxOutputTokens?: number;
  temperature?: number;
  /** Override the hard abort deadline (ms). Defaults to {@link HELPER_OBJECT_TIMEOUT_MS}. */
  timeoutMs?: number;
};

/**
 * Structured-output sibling of {@link runHelperCompletion}: runs a single
 * helper-model call through `generateObject`, returning the validated object.
 * Same timeout + telemetry + usage-recording wrapper, so structured generators
 * (the space-setup proposal, …) don't re-implement the boilerplate. Throws
 * {@link HelperCompletionError} on timeout / provider failure.
 */
export async function runHelperObject<S extends z.ZodTypeAny>(
  input: HelperObjectInput<S>,
  deps: HelperCompletionDeps = {},
): Promise<{ object: z.infer<S>; modelId: string; generatedAt: string }> {
  await assertFeatureEnabled(input.featureKey);
  await assertFeatureCapAllows(input.featureKey);
  const resolved = await resolveCompletionModel(input.helperModelId);
  const chatModel = deps.buildChatModel
    ? await deps.buildChatModel(resolved.providerCredentialId, resolved.modelName)
    : await buildDefaultChatModel(resolved.providerCredentialId, resolved.modelName);

  return withLlmSpan(input.attribution.phase, async () => {
    const startedAt = Date.now();
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      input.timeoutMs ?? HELPER_OBJECT_TIMEOUT_MS,
    );
    const result = await generateObject({
      model: chatModel,
      schema: input.schema,
      system: input.system,
      prompt: input.prompt,
      temperature: input.temperature ?? DEFAULT_TEMPERATURE,
      maxOutputTokens: input.maxOutputTokens ?? DEFAULT_OBJECT_MAX_OUTPUT_TOKENS,
      abortSignal: controller.signal,
      experimental_telemetry: llmTelemetry(input.attribution.phase, input.attribution),
    })
      .catch((err: unknown) => {
        throw new HelperCompletionError(
          controller.signal.aborted || isAbortError(err) ? "timeout" : "provider_error",
          { cause: err },
        );
      })
      .finally(() => clearTimeout(timeout));
    const latencyMs = Date.now() - startedAt;
    await recordLlmUsage({
      kind: "complete",
      provider: resolved.providerKind,
      modelKind: "completion",
      modelId: resolved.completionModelId,
      modelName: resolved.modelName,
      pricing: resolved.pricing,
      tokens: {
        inputTokens: result.usage.inputTokens,
        outputTokens: result.usage.outputTokens,
        cachedInputTokens: result.usage.inputTokenDetails?.cacheReadTokens,
        reasoningTokens: result.usage.outputTokenDetails?.reasoningTokens,
      },
      latencyMs,
      attribution: input.attribution,
    });

    return {
      object: result.object as z.infer<S>,
      modelId: resolved.completionModelId,
      generatedAt: new Date().toISOString(),
    };
  });
}

function isAbortError(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "name" in err &&
    (err as { name?: unknown }).name === "AbortError"
  );
}

async function buildDefaultChatModel(
  providerCredentialId: string,
  modelName: string,
): Promise<LanguageModelV3> {
  const cred = await loadProviderCredential(providerCredentialId);
  if (!cred) throw new Error(`provider_credential ${providerCredentialId} not found`);
  return chatModelForCredential(cred, modelName);
}

/**
 * Normalize a model's free-text reply into a single-line description: strip
 * wrapping quotes, collapse whitespace, and clamp to `maxChars`.
 */
export function sanitizeDescription(text: string, maxChars: number): string {
  return text
    .trim()
    .replace(/^["']+|["']+$/g, "")
    .replace(/\s+/g, " ")
    .slice(0, maxChars)
    .trim();
}

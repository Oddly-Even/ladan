/**
 * Runtime groundedness scorer for the synthesis tools (`qa` / `overview` /
 * `deep_research`).
 *
 * After a synthesis graph writes its cited prose, this scorer checks the answer
 * against the SAME source material the synthesizer was given: it decomposes the
 * answer into atomic claims, verifies each against the numbered sources, and
 * returns a 0..1 groundedness score plus the unsupported claims and any
 * contradictions it found between sources. It is the runtime counterpart to the
 * eval-harness `answer-judge` (src/lib/eval/answer-judge.ts), cloned from the
 * same `resolveCompletionModel` + `generateObject` + `recordLlmUsage` shape.
 *
 * Wired as an OPTIONAL per-tool knob, mirroring reranking: a tool injects the
 * `score` closure into its graph deps only when the operator set a groundedness
 * model. The graph stays model-resolution-agnostic.
 *
 * Fail-open: a scoring failure must never break an answer the user already has.
 * The caller treats a thrown/timed-out scorer as "no score" (null).
 */
import { generateObject } from "ai";
import { z } from "zod";
import type { LanguageModelV3 } from "@ai-sdk/provider";

import { chatModelForCredential, resolveCompletionModel } from "@/lib/llm/chat-model";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { llmTelemetry } from "@/lib/usage/telemetry";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import { assertFeatureEnabled } from "@/lib/usage/feature-settings";
import { assertFeatureCapAllows } from "@/lib/usage/cost-caps";
import type { CallPhase, UsageAttribution } from "@/lib/usage/types";

/** A numbered source as the synthesizer saw it (the grounding reference). */
export type GroundednessSource = {
  n: number;
  title: string | null;
  text: string;
};

export type GroundednessResult = {
  /** 0..1: share of the answer's claims supported by the cited sources. */
  score: number;
  /** Claims the sources do not support (verbatim or paraphrased from the answer). */
  unsupportedClaims: string[];
  /** Points where the sources disagree with each other or with the answer. */
  contradictions: string[];
  /** One-sentence rationale. */
  reasoning: string;
};

export type GroundednessScorer = {
  score(input: {
    query: string;
    answer: string;
    sources: GroundednessSource[];
  }): Promise<GroundednessResult>;
};

/** The injectable scoring closure — what a graph dep carries (mirrors rerank). */
export type ScoreGroundednessFn = GroundednessScorer["score"];

/**
 * Run a (possibly absent) scorer fail-open. Returns null when no scorer is
 * wired or the scoring call fails, so a synthesis answer the user already has
 * is never lost to a bookkeeping error.
 */
export async function safeScoreGroundedness(
  fn: ScoreGroundednessFn | undefined,
  input: { query: string; answer: string; sources: GroundednessSource[] },
): Promise<GroundednessResult | null> {
  if (!fn) return null;
  try {
    return await fn(input);
  } catch (err) {
    logger.warn(
      { component: "groundedness-scorer", err: err instanceof Error ? err.message : String(err) },
      "groundedness scoring failed; continuing without a score",
    );
    return null;
  }
}

const GroundednessSchema = z.object({
  score: z.number().min(0).max(1),
  unsupportedClaims: z.array(z.string()),
  contradictions: z.array(z.string()),
  reasoning: z.string(),
});

/** Bounds on what the scorer sees, to keep the per-call prompt cheap. */
const ANSWER_CHARS = 4000;
const SOURCE_CHARS = 1200;
const MAX_SOURCES = 20;

async function buildDefaultChatModel(
  providerCredentialId: string,
  modelName: string,
): Promise<LanguageModelV3> {
  const cred = await loadProviderCredential(providerCredentialId);
  if (!cred) throw new Error(`provider_credential ${providerCredentialId} not found`);
  return chatModelForCredential(cred, modelName);
}

export async function createGroundednessScorer(
  completionModelId: string,
  attribution: Omit<UsageAttribution, "phase">,
  phase: CallPhase,
  buildChatModel?: (
    providerCredentialId: string,
    modelName: string,
  ) => Promise<LanguageModelV3> | LanguageModelV3,
): Promise<GroundednessScorer> {
  const resolved = await resolveCompletionModel(completionModelId);
  const model = buildChatModel
    ? await buildChatModel(resolved.providerCredentialId, resolved.modelName)
    : await buildDefaultChatModel(resolved.providerCredentialId, resolved.modelName);

  return {
    async score({ query, answer, sources }): Promise<GroundednessResult> {
      // Optional feature: a disabled or capped groundedness scorer throws, which
      // `safeScoreGroundedness` catches → the answer is returned with no score.
      await assertFeatureEnabled("groundedness");
      await assertFeatureCapAllows("groundedness");
      return withLlmSpan(phase, async () => {
        const startedAt = Date.now();
        const sourceBlock =
          sources
            .slice(0, MAX_SOURCES)
            .map((s) => `[${s.n}] ${s.title ?? "(untitled)"}\n${s.text.slice(0, SOURCE_CHARS)}`)
            .join("\n\n") || "(no sources)";

        const result = await generateObject({
          model,
          schema: GroundednessSchema,
          system:
            "You verify whether a generated answer is grounded in its sources. Break the answer " +
            "into atomic factual claims and check each against the numbered sources. Return " +
            "`score` in [0,1] = the fraction of claims fully supported by the sources (1 = every " +
            "claim is supported, 0 = none are). List in `unsupportedClaims` any claim the sources " +
            "do not support (a hallucination or an unsupported inference). List in `contradictions` " +
            "any point where the sources disagree with each other or with the answer; prefer the " +
            "source carrying the more recent date when they conflict. Ignore generic framing and " +
            "hedging. Return a one-sentence `reasoning`.",
          prompt:
            `Question: ${query}\n\n` +
            `Generated answer:\n${answer.slice(0, ANSWER_CHARS)}\n\n` +
            `Numbered sources:\n${sourceBlock}`,
          // A stalled provider must not hang the tool call; the caller fails open.
          abortSignal: AbortSignal.timeout(loadConfig().EVAL_JUDGE_TIMEOUT_MS),
          experimental_telemetry: llmTelemetry(phase, { ...attribution, phase }),
        });

        const latencyMs = Date.now() - startedAt;
        logger.info(
          {
            component: "groundedness-scorer",
            phase,
            model: resolved.modelName,
            provider: resolved.providerKind,
            latencyMs,
            score: result.object.score,
          },
          "groundedness score",
        );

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
          attribution: { ...attribution, phase },
        });

        return result.object;
      });
    },
  };
}

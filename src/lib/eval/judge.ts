/**
 * LLM-as-judge for eval runs — an opt-in faithfulness grader layered on top of
 * the deterministic positional metrics. Given a question and the passages a run
 * retrieved, it scores 0–1 whether those passages contain a faithful, sufficient
 * answer. Cloned from the deep-retrieve judge (`createCompletionModelJudge`):
 * resolve the operator-chosen completion model once, drive `generateObject`,
 * and record a `usage_event` (phase `eval-score-faithfulness`) per call.
 *
 * Isolated behind the `EvalJudge` interface so `runEval` can inject a
 * deterministic judge in tests instead of mocking the AI SDK; the production
 * factory accepts a `buildChatModel` seam for the same reason.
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
import type { UsageAttribution } from "@/lib/usage/types";
import type { ExpectedSource, SearchHit } from "./types";

export type FaithfulnessResult = { score: number; reasoning: string };

export type EvalJudge = {
  scoreFaithfulness(
    query: string,
    hits: SearchHit[],
    expected: ExpectedSource[],
  ): Promise<FaithfulnessResult>;
};

const FaithfulnessSchema = z.object({
  score: z.number().min(0).max(1),
  reasoning: z.string(),
});

/** How much of each passage the judge sees, and how many passages at most. */
const SNIPPET_CHARS = 800;
const MAX_PASSAGES = 12;

async function buildDefaultChatModel(
  providerCredentialId: string,
  modelName: string,
): Promise<LanguageModelV3> {
  const cred = await loadProviderCredential(providerCredentialId);
  if (!cred) throw new Error(`provider_credential ${providerCredentialId} not found`);
  return chatModelForCredential(cred, modelName);
}

export async function createEvalJudge(
  completionModelId: string,
  attribution: Omit<UsageAttribution, "phase">,
  buildChatModel?: (
    providerCredentialId: string,
    modelName: string,
  ) => Promise<LanguageModelV3> | LanguageModelV3,
): Promise<EvalJudge> {
  const resolved = await resolveCompletionModel(completionModelId);
  const model = buildChatModel
    ? await buildChatModel(resolved.providerCredentialId, resolved.modelName)
    : await buildDefaultChatModel(resolved.providerCredentialId, resolved.modelName);

  return {
    async scoreFaithfulness(query, hits, expected): Promise<FaithfulnessResult> {
      return withLlmSpan("eval-score-faithfulness", async () => {
        const startedAt = Date.now();
        const passages =
          hits
            .slice(0, MAX_PASSAGES)
            .map((h, i) => `[${i}] ${h.title ?? "(untitled)"}\n${h.text.slice(0, SNIPPET_CHARS)}`)
            .join("\n\n") || "(no passages retrieved)";
        const expectedList =
          expected.length > 0 ? expected.map((e) => `- ${e.label}`).join("\n") : "(none specified)";

        const result = await generateObject({
          model,
          schema: FaithfulnessSchema,
          system:
            "You grade whether retrieved passages contain a faithful, sufficient answer to the " +
            "user's question. Return `score` in [0,1] (1 = the passages fully and accurately " +
            "answer it; 0.5 = partial; 0 = not answerable from these passages) and a one-sentence " +
            "`reasoning`. Judge only what the passages actually say — do not use outside knowledge.",
          prompt:
            `Question: ${query}\n\n` +
            `Expected sources (reference, may be incomplete):\n${expectedList}\n\n` +
            `Retrieved passages:\n${passages}`,
          // A stalled or slow provider must not hang the worker; on abort the
          // caller's fail-open try/catch records the failure and the run finishes.
          abortSignal: AbortSignal.timeout(loadConfig().EVAL_JUDGE_TIMEOUT_MS),
          experimental_telemetry: llmTelemetry("eval-score-faithfulness", {
            ...attribution,
            phase: "eval-score-faithfulness",
          }),
        });

        const latencyMs = Date.now() - startedAt;
        // Throughput log to diagnose a slow judge: low output-tokens/sec points
        // at the model/endpoint (e.g. guided-JSON decoding); high input tokens
        // points at the prompt (passage count/size).
        const outTok = result.usage.outputTokens ?? 0;
        logger.info(
          {
            component: "eval-judge",
            model: resolved.modelName,
            provider: resolved.providerKind,
            latencyMs,
            inputTokens: result.usage.inputTokens ?? 0,
            outputTokens: outTok,
            outTokPerSec: latencyMs > 0 ? Math.round((outTok / latencyMs) * 1000) : null,
          },
          "eval judge call",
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
          attribution: { ...attribution, phase: "eval-score-faithfulness" },
        });

        return result.object;
      });
    },
  };
}

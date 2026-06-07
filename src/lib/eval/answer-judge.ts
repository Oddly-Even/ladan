/**
 * LLM-as-judge for *synthesis* eval arms (`overview` / `deep_research`) — the
 * answer-quality counterpart to `judge.ts` (which grades retrieval-arm
 * faithfulness over passages). Given a question, the prose answer a synthesis
 * tool produced, its citations, and an optional reference answer, it scores 0–1
 * whether the answer is correct, complete, and grounded in its citations.
 *
 * Cloned from `createEvalJudge`: resolve the operator-chosen completion model
 * once, drive `generateObject`, record a `usage_event` (phase
 * `eval-score-answer`). Isolated behind the `AnswerJudge` interface so `runEval`
 * can inject a deterministic judge in tests; the production factory accepts a
 * `buildChatModel` seam for the same reason.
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
import type { EvalCitation } from "./types";

export type AnswerVerdict = { score: number; reasoning: string };

export type AnswerJudge = {
  scoreAnswer(
    query: string,
    answer: string,
    citations: EvalCitation[],
    referenceAnswer?: string | null,
  ): Promise<AnswerVerdict>;
};

const AnswerSchema = z.object({
  score: z.number().min(0).max(1),
  reasoning: z.string(),
});

/** How much of the answer the judge sees, and how many citations at most. */
const ANSWER_CHARS = 4000;
const REFERENCE_CHARS = 2000;
const MAX_CITATIONS = 20;

async function buildDefaultChatModel(
  providerCredentialId: string,
  modelName: string,
): Promise<LanguageModelV3> {
  const cred = await loadProviderCredential(providerCredentialId);
  if (!cred) throw new Error(`provider_credential ${providerCredentialId} not found`);
  return chatModelForCredential(cred, modelName);
}

export async function createAnswerJudge(
  completionModelId: string,
  attribution: Omit<UsageAttribution, "phase">,
  buildChatModel?: (
    providerCredentialId: string,
    modelName: string,
  ) => Promise<LanguageModelV3> | LanguageModelV3,
): Promise<AnswerJudge> {
  const resolved = await resolveCompletionModel(completionModelId);
  const model = buildChatModel
    ? await buildChatModel(resolved.providerCredentialId, resolved.modelName)
    : await buildDefaultChatModel(resolved.providerCredentialId, resolved.modelName);

  return {
    async scoreAnswer(query, answer, citations, referenceAnswer): Promise<AnswerVerdict> {
      return withLlmSpan("eval-score-answer", async () => {
        const startedAt = Date.now();
        const citationList =
          citations
            .slice(0, MAX_CITATIONS)
            .map((c) => `[${c.n}] ${c.title ?? "(untitled)"} — ${c.url}`)
            .join("\n") || "(no citations)";
        const reference = referenceAnswer?.trim().length
          ? `Reference answer (gold; the answer should agree with this):\n${referenceAnswer.slice(0, REFERENCE_CHARS)}\n\n`
          : "";

        const result = await generateObject({
          model,
          schema: AnswerSchema,
          system:
            "You grade the quality of a generated answer to a question. Return `score` in " +
            "[0,1] judging three things together: correctness (is it accurate), completeness " +
            "(does it fully address the question), and grounding (do the cited sources plausibly " +
            "support the claims). 1 = fully correct, complete, and grounded; 0.5 = partial or " +
            "weakly grounded; 0 = wrong, off-topic, or ungrounded. When a reference answer is " +
            "given, weight agreement with it heavily. Return a one-sentence `reasoning`.",
          prompt:
            `Question: ${query}\n\n` +
            reference +
            `Generated answer:\n${answer.slice(0, ANSWER_CHARS)}\n\n` +
            `Citations:\n${citationList}`,
          // A stalled provider must not hang the worker; on abort the caller's
          // fail-open try/catch records the failure and the run finishes.
          abortSignal: AbortSignal.timeout(loadConfig().EVAL_JUDGE_TIMEOUT_MS),
          experimental_telemetry: llmTelemetry("eval-score-answer", {
            ...attribution,
            phase: "eval-score-answer",
          }),
        });

        const latencyMs = Date.now() - startedAt;
        const outTok = result.usage.outputTokens ?? 0;
        logger.info(
          {
            component: "eval-answer-judge",
            model: resolved.modelName,
            provider: resolved.providerKind,
            latencyMs,
            inputTokens: result.usage.inputTokens ?? 0,
            outputTokens: outTok,
          },
          "eval answer judge call",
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
          attribution: { ...attribution, phase: "eval-score-answer" },
        });

        return result.object;
      });
    },
  };
}

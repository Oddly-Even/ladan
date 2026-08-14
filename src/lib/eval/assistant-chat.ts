/**
 * Assistant-arm executor — the host-LLM-in-the-loop counterpart of
 * `run-eval.ts`'s `runTool`. Simulates what a downstream integration (an
 * OpenWebUI model, an Eneo assistant) does with a grant: the chosen host
 * completion model gets the arm's resolved system prompt (the grant's REAL
 * steering prompt, unless overridden) + the grant's real tool surface over the
 * in-memory MCP client, and *chooses* which tools to call for the question.
 *
 * The connection is the grant's WHOLE virtual tool surface — the same
 * `runtimeToolResolver` build the public chat endpoints run on — not one
 * endpoint: a provisioned integration holds the grant, so the simulation sees
 * its max access. The loop wiring mirrors `/api/mcp-playground/chat`
 * (discovery catalog union, `activeTools` gating, `prepareStep` re-listing)
 * minus streaming, plan mode, elicitation, and attachments — an eval wants one
 * deterministic pass, not an interactive session. Unlike the playground, the
 * system prompt is NOT the hard-coded test-client prompt: evaluating the real
 * steering prompt is the point. `client.getInstructions()` is deliberately not
 * folded in either — for a grant surface the initialize instructions ARE the
 * steering prompt, and folding both would double it.
 */
import { generateText, stepCountIs } from "ai";
import type { LanguageModelV3 } from "@ai-sdk/provider";
import { loadConfig } from "@/lib/config";
import type { SearchDeps } from "@/lib/mcp/search-service";
import { resolveApiKeyCeiling } from "@/lib/auth/api-keys";
import {
  connectInProcessMcpClient,
  type ConnectInProcessMcpInput,
} from "@/lib/mcp/tools/playground-mcp-client";
import { GRANT_CHAT_SERVER_ID, GRANT_CHAT_SLUG, runtimeToolResolver } from "@/lib/runtime/surface";
import { runtimeToolModels } from "@/lib/runtime/policy";
import type { ToolContext } from "@/lib/mcp/templates/types";
import {
  buildAiSdkToolsFromDefs,
  listToolsSafe,
  type AdapterToolOutput,
  type McpToolDef,
} from "@/lib/mcp/chat/mcp-tools-adapter";
import { chatModelForCredential, resolveCompletionModel } from "@/lib/llm/chat-model";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { tracer } from "@/lib/otel";
import { computeToolflowScore, type ObservedToolCall } from "./tool-categories";
import {
  capTranscript,
  collectCitations,
  TRANSCRIPT_ARGS_CHARS,
  TRANSCRIPT_RESULT_CHARS,
} from "./transcript";
import type {
  EvalCitation,
  EvalTranscript,
  EvalTranscriptItem,
  ResolvedAssistantArm,
  ToolflowScore,
} from "./types";

export type AssistantChatOutcome = {
  metricKind: "toolflow";
  /** The host's final prose answer. */
  answer: string;
  /** Union of the citations its tool calls returned, deduped by URL. */
  citations: EvalCitation[];
  transcript: EvalTranscript;
  toolflow: ToolflowScore;
};

export type AssistantQuestion = {
  id: string;
  /** What the simulated end-user sends (the question, or a built recipe body). */
  userMessage: string;
  expectedTools: string[];
  noToolExpected: boolean;
};

type BuildChatModel = (
  providerCredentialId: string,
  modelName: string,
) => Promise<LanguageModelV3> | LanguageModelV3;

export type RunAssistantChatDeps = {
  /** Fake host model seam (tests). */
  buildChatModel?: BuildChatModel;
  /** Deterministic embedder for the in-process tools' own search path (tests). */
  searchDeps?: SearchDeps;
};

const ZERO_TRACE = "0".repeat(32);

/**
 * Run one assistant-arm question end to end: connect as the grant, drive the
 * agentic loop, and score the tool-call sequence. Throws on loop failure /
 * timeout — the caller's fail-open branch records a zeroed result.
 */
export async function runAssistantChat(
  resolved: ResolvedAssistantArm,
  question: AssistantQuestion,
  runId: string,
  variant: "a" | "b",
  deps: RunAssistantChatDeps = {},
): Promise<{ outcome: AssistantChatOutcome; traceId: string | null; latencyMs: number }> {
  const startedAt = Date.now();
  const toolDeps = deps.searchDeps ? { searchDeps: deps.searchDeps } : undefined;
  // One grant-scoped connection over the virtual grant surface — mirrors
  // `buildEndpointChatToolSurface` (the public chat endpoints' wiring): the
  // access ceiling threads via `access.keyCeiling`, the tools build from it
  // via `runtimeToolResolver`, and the synthesis tools run on the arm's
  // host model.
  const ceiling = await resolveApiKeyCeiling(resolved.apiKeyId);
  const connect = (exposure: "flat" | "discovery", sessionId: string) => {
    const ctx: ToolContext = {
      mcpServerId: GRANT_CHAT_SERVER_ID,
      mcpServerSlug: GRANT_CHAT_SLUG,
      publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
      caller: null,
      actor: null,
      supportsElicitation: false,
    };
    const input: ConnectInProcessMcpInput = {
      mcpServerId: GRANT_CHAT_SERVER_ID,
      ctx,
      access: { apiKeyId: resolved.apiKeyId, identity: null, keyCeiling: ceiling },
      sessionId,
      exposure: [exposure],
      // Eval scores groundedness via its own metric family, not the scorer, so
      // the simulated host takes only its completion model.
      resolveTools: runtimeToolResolver(
        runtimeToolModels({ completionModelId: resolved.hostCompletionModelId }),
      ),
      toolDeps,
    };
    return connectInProcessMcpClient(input);
  };
  return tracer.startActiveSpan("eval.assistant", async (span) => {
    // Fresh session per question×variant — load-bearing under discovery, whose
    // per-session loaded-tool set persists in Redis: a shared session would
    // leak activated tools between questions and corrupt routing metrics.
    const sessionId = `eval-${runId}-${question.id}-${variant}`;
    const connection = await connect(resolved.exposure, sessionId);
    try {
      const tid = span.spanContext().traceId;
      const traceId = tid && tid !== ZERO_TRACE ? tid : null;

      const liveDefs = await listToolsSafe(connection.client);
      // With discovery on, the hidden tools aren't in the live list yet, but the
      // AI SDK needs every tool defined up front (`activeTools` only narrows).
      // Enumerate the full catalog via a throwaway flat connection and gate
      // visibility per step — same dance as the playground chat route.
      let toolDefs: McpToolDef[] = liveDefs;
      let activeTools: string[] | undefined;
      const discovery = resolved.exposure === "discovery";
      if (discovery) {
        const flat = await connect("flat", sessionId);
        try {
          const catalog = await listToolsSafe(flat.client);
          const byName = new Map<string, McpToolDef>();
          for (const def of [...liveDefs, ...catalog]) {
            if (!byName.has(def.name)) byName.set(def.name, def);
          }
          toolDefs = [...byName.values()];
          activeTools = liveDefs.map((d) => d.name);
        } finally {
          await flat.close();
        }
      }
      const tools = buildAiSdkToolsFromDefs(connection.client, toolDefs);

      const host = await resolveCompletionModel(resolved.hostCompletionModelId);
      let model: LanguageModelV3;
      if (deps.buildChatModel) {
        model = await deps.buildChatModel(host.providerCredentialId, host.modelName);
      } else {
        const cred = await loadProviderCredential(host.providerCredentialId);
        if (!cred) throw new Error(`provider_credential ${host.providerCredentialId} not found`);
        model = chatModelForCredential(cred, host.modelName);
      }

      const result = await generateText({
        model,
        system: resolved.systemPrompt,
        tools,
        activeTools,
        // Re-read the live tool list before each step so load_tools-enabled
        // tools become callable (discovery surfaces).
        prepareStep: discovery
          ? async () => ({
              activeTools: (await listToolsSafe(connection.client)).map((d) => d.name),
            })
          : undefined,
        stopWhen: stepCountIs(resolved.maxSteps),
        messages: [{ role: "user", content: question.userMessage }],
        abortSignal: AbortSignal.timeout(loadConfig().EVAL_ASSISTANT_TIMEOUT_MS),
      });

      // Host-model cost. The tools' own LLM/embed calls run the live path and
      // attribute to the endpoint as they would in production (not evalRunId).
      await recordLlmUsage({
        kind: "complete",
        provider: host.providerKind,
        modelKind: "completion",
        modelId: host.completionModelId,
        modelName: host.modelName,
        pricing: host.pricing,
        tokens: {
          inputTokens: result.totalUsage.inputTokens,
          outputTokens: result.totalUsage.outputTokens,
          cachedInputTokens: result.totalUsage.inputTokenDetails?.cacheReadTokens,
          reasoningTokens: result.totalUsage.outputTokenDetails?.reasoningTokens,
        },
        latencyMs: Date.now() - startedAt,
        // No mcpServerId: the arm runs the virtual grant surface, not an
        // endpoint. Run cost keys off evalRunId.
        attribution: {
          phase: "eval-assistant-chat",
          evalRunId: runId,
          toolName: "eval",
        },
      });

      // Ordered call sequence + transcript from the finished steps.
      const calls: ObservedToolCall[] = [];
      const outputs: AdapterToolOutput[] = [];
      const items: EvalTranscriptItem[] = [
        { type: "system", text: resolved.systemPrompt },
        { type: "user", text: question.userMessage },
      ];
      for (const step of result.steps) {
        for (const call of step.toolCalls) {
          calls.push({
            name: call.toolName,
            toolKind: resolved.toolKindByName[call.toolName] ?? null,
          });
          items.push({
            type: "tool_call",
            name: call.toolName,
            toolKind: resolved.toolKindByName[call.toolName] ?? null,
            args: JSON.stringify(call.input ?? {}).slice(0, TRANSCRIPT_ARGS_CHARS),
          });
        }
        for (const tr of step.toolResults) {
          const out = tr.output as AdapterToolOutput;
          outputs.push(out);
          items.push({
            type: "tool_result",
            name: tr.toolName,
            text: (out.text ?? "").slice(0, TRANSCRIPT_RESULT_CHARS),
            isError: out.isError === true,
          });
        }
        if (step.text.trim()) items.push({ type: "assistant", text: step.text });
      }

      const outcome: AssistantChatOutcome = {
        metricKind: "toolflow",
        answer: result.text,
        citations: collectCitations(outputs),
        transcript: capTranscript(items),
        toolflow: computeToolflowScore(
          calls,
          question.expectedTools,
          question.noToolExpected,
          result.steps.length,
        ),
      };
      return { outcome, traceId, latencyMs: Date.now() - startedAt };
    } finally {
      await connection.close();
      span.end();
    }
  });
}

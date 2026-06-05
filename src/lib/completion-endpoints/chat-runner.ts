/**
 * Shared chat runner for a completion endpoint — the single place that both the
 * public route (`/api/public-chat/[slug]/chat`) and the operator preview
 * (`/api/completion-endpoints/[id]/preview-chat`) call. Connects each attached
 * MCP server read-only, merges their tools, and streams the model's grounded
 * answer as an AI SDK UIMessage stream. Same pipeline as the operator chat
 * preview (`/api/mcp-playground/chat`), minus elicitation/plan/attachments.
 */
import { stepCountIs, streamText, type ModelMessage, type ToolSet } from "ai";
import type { LanguageModelV3 } from "@ai-sdk/provider";
import { connectPlaygroundMcpClient } from "@/lib/mcp/tools/playground-mcp-client";
import { buildAiSdkToolsFromDefs, listToolsSafe } from "@/lib/mcp/chat/mcp-tools-adapter";
import { recordLlmUsage } from "@/lib/usage/recorder";
import type { ResolvedCompletionModel } from "@/lib/llm/chat-model";
import type { AppLocale } from "@/i18n/routing";
import { logger } from "@/lib/logger";

const log = logger.child({ component: "endpoint-chat" });

/** Read-only demo: a couple of search calls + the answer. */
const MAX_STEPS = 8;

const SYSTEM_PROMPT =
  "You are a demo assistant for one organization's own knowledge base, reachable through the " +
  "available MCP tools. Answer the user by USING THE AVAILABLE TOOLS to look things up — do not " +
  "rely on your own prior knowledge for questions about specific topics, places, people, documents, " +
  "or services. Call the most relevant tool before answering and base your answer on what it " +
  "returns, citing the sources it provides. If the tools return nothing useful, say so plainly " +
  "instead of inventing facts. Only skip tools for pure chit-chat (greetings, thanks). " +
  "Reply in the user's language (default Swedish).";

export type RunEndpointChatInput = {
  model: LanguageModelV3;
  /** For usage attribution / pricing. */
  resolved: ResolvedCompletionModel;
  /** Attached MCP server slugs (read-only), in order. */
  serverSlugs: string[];
  sessionId: string;
  modelMessages: ModelMessage[];
  locale: AppLocale;
};

/**
 * Connect the attached servers and return a streamed `Response`. Throws if a
 * connection fails (the caller maps that to 502) — it closes any already-opened
 * connections first so a partial failure never leaks one.
 */
export async function runEndpointChat(input: RunEndpointChatInput): Promise<Response> {
  const connections: Awaited<ReturnType<typeof connectPlaygroundMcpClient>>[] = [];
  try {
    for (const serverSlug of input.serverSlugs) {
      connections.push(
        await connectPlaygroundMcpClient({
          serverSlug,
          sessionId: input.sessionId,
          flatten: false,
          operator: undefined,
          readOnlyToolsOnly: true,
          locale: input.locale,
        }),
      );
    }
  } catch (err) {
    await Promise.all(connections.map((c) => c.close().catch(() => {})));
    throw err;
  }

  // Merge each server's tools into one set. On a name collision the first server
  // wins (prefixed composition is what MCP gateways are for — attach a gateway).
  const tools: ToolSet = {};
  const instructions: string[] = [];
  for (const conn of connections) {
    const defs = await listToolsSafe(conn.client);
    const built = buildAiSdkToolsFromDefs(conn.client, defs);
    for (const [name, tool] of Object.entries(built)) {
      if (name in tools) {
        log.warn({ name }, "duplicate tool across endpoint servers; keeping first");
        continue;
      }
      tools[name] = tool;
    }
    const ins = conn.client.getInstructions();
    if (ins) instructions.push(ins);
  }
  const system = instructions.length ? `${SYSTEM_PROMPT}\n\n${instructions.join("\n\n")}` : SYSTEM_PROMPT;

  const closeAll = () => Promise.all(connections.map((c) => c.close().catch(() => {})));
  const startedAt = Date.now();
  const { resolved } = input;

  const result = streamText({
    model: input.model,
    system,
    tools,
    stopWhen: stepCountIs(MAX_STEPS),
    messages: input.modelMessages,
    onFinish: async ({ totalUsage }) => {
      await recordLlmUsage({
        kind: "complete",
        provider: resolved.providerKind,
        modelKind: "completion",
        modelId: resolved.completionModelId,
        modelName: resolved.modelName,
        pricing: resolved.pricing,
        tokens: {
          inputTokens: totalUsage.inputTokens,
          outputTokens: totalUsage.outputTokens,
          cachedInputTokens: totalUsage.inputTokenDetails?.cacheReadTokens,
          reasoningTokens: totalUsage.outputTokenDetails?.reasoningTokens,
        },
        latencyMs: Date.now() - startedAt,
        attribution: {
          phase: "mcp-chat-synth",
          mcpServerId: connections[0]?.mcpServerId ?? null,
          mcpSessionId: input.sessionId,
        },
      }).catch((err) => log.warn({ err }, "endpoint chat: usage record failed"));
      await closeAll();
    },
    onError: async ({ error }) => {
      log.error({ err: error }, "endpoint chat stream error");
      await closeAll();
    },
  });

  return result.toUIMessageStreamResponse();
}

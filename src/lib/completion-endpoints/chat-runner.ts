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
  /** Files staged via /api/uploads; handed to the model as URLs to ingest itself. */
  attachments?: { name: string; url: string }[];
  locale: AppLocale;
};

/**
 * Fold attached staging URLs into the latest user turn as an instruction to
 * ingest them with the server's own tool (mirrors the operator playground).
 */
function appendAttachmentNote(
  modelMessages: ModelMessage[],
  attachments: { name: string; url: string }[] | undefined,
): void {
  if (!attachments || attachments.length === 0) return;
  const note =
    `The user attached ${attachments.length} file(s). Ingest them with the appropriate tool ` +
    `before answering, using these URLs:\n` +
    attachments.map((a) => `- ${a.name}: ${a.url}`).join("\n");
  const last = modelMessages[modelMessages.length - 1];
  if (last && last.role === "user") {
    if (typeof last.content === "string") last.content = `${last.content}\n\n${note}`;
    else last.content.push({ type: "text", text: `\n\n${note}` });
  } else {
    modelMessages.push({ role: "user", content: note });
  }
}

/**
 * Sanitize an MCP server slug into an MCP-safe tool-name prefix
 * (`^[a-z0-9_]+$`, capped at 32 like gateway member prefixes). Slugs may carry
 * hyphens, which aren't valid in tool names, so collapse them to `_`.
 */
function toolPrefix(slug: string): string {
  const p = slug
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
  return p || "srv";
}

/**
 * Connect the attached servers and return a streamed `Response`. A server that
 * fails to connect is skipped (logged); only errors if none connect. Each
 * server's tools are namespaced by a slug prefix so duplicate tool names across
 * servers stay distinct.
 */
export async function runEndpointChat(input: RunEndpointChatInput): Promise<Response> {
  // Connect each attached server independently: a single misconfigured server
  // (e.g. one pointing at a deleted collection) is skipped with a warning rather
  // than failing the whole endpoint. Only error if none connect.
  type Connection = Awaited<ReturnType<typeof connectPlaygroundMcpClient>>;
  const connected: { conn: Connection; serverSlug: string }[] = [];
  for (const serverSlug of input.serverSlugs) {
    try {
      const conn = await connectPlaygroundMcpClient({
        serverSlug,
        sessionId: input.sessionId,
        flatten: false,
        operator: undefined,
        readOnlyToolsOnly: true,
        locale: input.locale,
      });
      connected.push({ conn, serverSlug });
    } catch (err) {
      log.warn(
        { err, serverSlug },
        "endpoint chat: skipping attached server that failed to connect",
      );
    }
  }
  if (connected.length === 0) {
    throw new Error("no attached MCP server could be connected");
  }

  // Always namespace each server's tools by a sanitized slug prefix
  // (`hudiksvall__search_eservices`), so two servers exposing the same tool name
  // stay distinct and the model can target each. Mirrors gateway tool prefixing.
  // The AI SDK key is what the model calls; `execute` still invokes the original
  // tool name on its own client (see mcp-tools-adapter), so re-keying is safe.
  const tools: ToolSet = {};
  const instructions: string[] = [];
  for (const { conn, serverSlug } of connected) {
    const defs = await listToolsSafe(conn.client);
    const built = buildAiSdkToolsFromDefs(conn.client, defs);
    const prefix = toolPrefix(serverSlug);
    for (const [name, tool] of Object.entries(built)) {
      const key = `${prefix}__${name}`;
      if (key in tools) {
        // Only possible if two distinct slugs sanitize to the same prefix.
        log.warn({ key, serverSlug }, "endpoint chat: prefixed tool name collides; skipping");
        continue;
      }
      tools[key] = tool;
    }
    const ins = conn.client.getInstructions();
    if (ins) instructions.push(ins);
  }
  const system = instructions.length
    ? `${SYSTEM_PROMPT}\n\n${instructions.join("\n\n")}`
    : SYSTEM_PROMPT;

  appendAttachmentNote(input.modelMessages, input.attachments);

  const closeAll = () => Promise.all(connected.map(({ conn }) => conn.close().catch(() => {})));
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
          mcpServerId: connected[0]?.conn.mcpServerId ?? null,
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

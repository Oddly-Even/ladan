/**
 * Shared chat runner for a completion endpoint — the single place that both the
 * public route (`/api/public-chat/[slug]/chat`) and the operator preview
 * (`/api/completion-endpoints/[id]/preview-chat`) call.
 *
 * The tool surface is built from the endpoint's **grant**: one grant-scoped,
 * read-only in-process MCP connection over the virtual grant surface
 * (`grantChatToolResolver` — no `mcp_server` row; the grant's collection +
 * capability ceiling is threaded through `createMcpServerInstance`,
 * identically to the wire). One `search_knowledge` spans the grant's whole
 * collection set regardless of how many embedding models it crosses; the
 * model streams a grounded answer as an AI SDK UIMessage stream. Same
 * pipeline as the operator chat preview (`/api/mcp-playground/chat`), minus
 * elicitation/plan/attachments.
 */
import { stepCountIs, streamText, type ModelMessage, type ToolSet } from "ai";
import type { LanguageModelV3 } from "@ai-sdk/provider";
import { loadConfig } from "@/lib/config";
import { resolveApiKeyCeiling } from "@/lib/auth/api-keys";
import { connectInProcessMcpClient } from "@/lib/mcp/tools/playground-mcp-client";
import type { ToolContext } from "@/lib/mcp/templates/types";
import { buildAiSdkToolsFromDefs, listToolsSafe } from "@/lib/mcp/chat/mcp-tools-adapter";
import { recordLlmUsage } from "@/lib/usage/recorder";
import type { ResolvedCompletionModel } from "@/lib/llm/chat-model";
import type { AppLocale } from "@/i18n/routing";
import { logger } from "@/lib/logger";
import { GRANT_CHAT_SERVER_ID, GRANT_CHAT_SLUG, grantChatToolResolver } from "./grant-tool-surface";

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

/**
 * The endpoint row's model columns — what the surface's tools run on. Pass
 * the row itself; the tool-model fallback (`toolCompletionModelId` null ⇒
 * `completionModelId`) is applied here, in one place.
 */
export type EndpointModelConfig = {
  completionModelId: string;
  toolCompletionModelId: string | null;
  transcriptionModelId: string | null;
};

export type RunEndpointChatInput = {
  model: LanguageModelV3;
  /** For usage attribution / pricing. */
  resolved: ResolvedCompletionModel;
  /** The endpoint's chat-surface grant — its ceiling scopes every tool. */
  grantId: string;
  /** The endpoint row's model columns — picks the models the tools run on. */
  endpointModels: EndpointModelConfig;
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

/** The grant-scoped tool surface for one chat: ToolSet + teardown. */
export type EndpointChatToolSurface = {
  tools: ToolSet;
  /** The surface's MCP `instructions` (steering prompt), when present. */
  instructions: string[];
  /** Tears down the in-process connection. Call after the stream finishes. */
  closeAll: () => Promise<unknown>;
};

/**
 * Open ONE grant-scoped, read-only in-process MCP connection over the virtual
 * grant surface — `apiKeyId` threads the grant's collection + capability
 * ceiling, `grantChatToolResolver` builds the tools from that ceiling, and
 * the endpoint's model columns pick the completion/transcription models the
 * gated tools run on (configuration lives on the endpoint, access on the
 * grant). Exported for the integration tests, which assert the surface
 * without streaming a model.
 */
export async function buildEndpointChatToolSurface(input: {
  grantId: string;
  endpointModels: EndpointModelConfig;
  sessionId: string;
  locale: AppLocale;
}): Promise<EndpointChatToolSurface> {
  const ceiling = await resolveApiKeyCeiling(input.grantId);
  const toolModels = {
    completionModelId:
      input.endpointModels.toolCompletionModelId ?? input.endpointModels.completionModelId,
    transcriptionModelId: input.endpointModels.transcriptionModelId,
  };
  const ctx: ToolContext = {
    mcpServerId: GRANT_CHAT_SERVER_ID,
    mcpServerSlug: GRANT_CHAT_SLUG,
    publicBaseUrl: loadConfig().PUBLIC_BASE_URL,
    // Public chat surface: no OAuth caller, no operator actor.
    caller: null,
    actor: null,
    supportsElicitation: false,
    locale: input.locale,
  };
  const conn = await connectInProcessMcpClient({
    mcpServerId: GRANT_CHAT_SERVER_ID,
    ctx,
    access: { apiKeyId: input.grantId, identity: null, keyCeiling: ceiling },
    sessionId: input.sessionId,
    // The ToolSet is static for the stream — force the flat surface (a
    // discovery handshake could never add tools mid-stream) and scope every
    // tool to the grant's ceiling, read-only.
    exposure: ["flat"],
    readOnlyToolsOnly: true,
    resolveTools: grantChatToolResolver(toolModels),
  });

  const defs = await listToolsSafe(conn.client);
  if (defs.length === 0) {
    await conn.close().catch(() => {});
    throw new Error("no tools are in scope for this grant (no collections reachable)");
  }
  const tools = buildAiSdkToolsFromDefs(conn.client, defs);
  const ins = conn.client.getInstructions();
  return {
    tools,
    instructions: ins ? [ins] : [],
    closeAll: () => conn.close().catch(() => {}),
  };
}

/** Run the endpoint's model over its grant-scoped tools, streaming the answer. */
export async function runEndpointChat(input: RunEndpointChatInput): Promise<Response> {
  const surface = await buildEndpointChatToolSurface({
    grantId: input.grantId,
    endpointModels: input.endpointModels,
    sessionId: input.sessionId,
    locale: input.locale,
  });
  const { tools, instructions } = surface;
  const system = instructions.length
    ? `${SYSTEM_PROMPT}\n\n${instructions.join("\n\n")}`
    : SYSTEM_PROMPT;

  appendAttachmentNote(input.modelMessages, input.attachments);

  const closeAll = surface.closeAll;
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
          phase: "endpoint-chat-synth",
          mcpServerId: null,
          mcpSessionId: input.sessionId,
          apiKeyId: input.grantId,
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

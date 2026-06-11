/**
 * Shared chat runner for a completion endpoint — the single place that both the
 * public route (`/api/public-chat/[slug]/chat`) and the operator preview
 * (`/api/completion-endpoints/[id]/preview-chat`) call.
 *
 * The tool surface is built from the endpoint's **grant**, exactly like any
 * other consumer: resolve the grant's collection ceiling, find the universal
 * endpoint for each embedding model those collections live on (all models with
 * collections when the ceiling is unrestricted), and open one grant-scoped,
 * read-only in-process MCP connection per endpoint — `apiKeyId` threads the
 * grant's collection + capability ceiling through `createMcpServerInstance`,
 * identically to the wire. Tools are merged into one ToolSet with a per-server
 * slug prefix; the model streams a grounded answer as an AI SDK UIMessage
 * stream. Same pipeline as the operator chat preview
 * (`/api/mcp-playground/chat`), minus elicitation/plan/attachments.
 */
import { stepCountIs, streamText, type ModelMessage, type ToolSet } from "ai";
import type { LanguageModelV3 } from "@ai-sdk/provider";
import { inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection } from "@/lib/db/schema";
import { resolveApiKeyCeiling } from "@/lib/auth/api-keys";
import { ensureUniversalEndpointForEmbeddingModel } from "@/lib/mcp/provisioning";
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
  /** The endpoint's chat-surface grant — its ceiling scopes every tool. */
  grantId: string;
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
 * (`^[a-z0-9_]+$`, capped at 32 like tool-name prefixes). Slugs may carry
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
 * Resolve the universal endpoint slugs the grant's ceiling reaches: one per
 * embedding model of the ceiling's collections (every model that has
 * collections when the ceiling is unrestricted). The endpoints are ensured
 * idempotently — a fresh deployment whose collections predate the universal
 * model still resolves.
 */
async function endpointSlugsForGrant(grantId: string): Promise<string[]> {
  const ceiling = await resolveApiKeyCeiling(grantId);
  const modelRows =
    ceiling.collectionIds === null
      ? await db.selectDistinct({ embeddingModelId: collection.embeddingModelId }).from(collection)
      : await db
          .selectDistinct({ embeddingModelId: collection.embeddingModelId })
          .from(collection)
          .where(inArray(collection.id, ceiling.collectionIds));
  const slugs: string[] = [];
  for (const { embeddingModelId } of modelRows) {
    const ep = await ensureUniversalEndpointForEmbeddingModel(embeddingModelId, "api_key");
    slugs.push(ep.slug);
  }
  return slugs.sort();
}

/** The grant-scoped tool surface for one chat: merged ToolSet + teardown. */
export type EndpointChatToolSurface = {
  tools: ToolSet;
  /** Per-endpoint MCP `instructions` (steering prompts), in slug order. */
  instructions: string[];
  /** Usage attribution: the first connected endpoint's id (if any). */
  firstMcpServerId: string | null;
  /** Tears down every in-process connection. Call after the stream finishes. */
  closeAll: () => Promise<unknown>;
};

/**
 * Connect the grant's universal endpoint(s) and merge their tools, each
 * connection grant-scoped (`apiKeyId` threads the collection + capability
 * ceiling) and read-only. An endpoint that fails to connect is skipped
 * (logged); throws only if none connect. Each endpoint's tools are namespaced
 * by a sanitized slug prefix (`universal_1__search_knowledge`) so duplicate
 * tool names across endpoints stay distinct — the AI SDK key is what the
 * model calls; `execute` still invokes the original tool name on its own
 * client (see mcp-tools-adapter), so re-keying is safe. Exported for the
 * integration tests, which assert the surface without streaming a model.
 */
export async function buildEndpointChatToolSurface(input: {
  grantId: string;
  sessionId: string;
  locale: AppLocale;
}): Promise<EndpointChatToolSurface> {
  const serverSlugs = await endpointSlugsForGrant(input.grantId);
  // Connect each endpoint independently: a single misconfigured one is skipped
  // with a warning rather than failing the whole chat. Only error if none
  // connect (e.g. a deployment with no collections at all).
  type Connection = Awaited<ReturnType<typeof connectPlaygroundMcpClient>>;
  const connected: { conn: Connection; serverSlug: string }[] = [];
  for (const serverSlug of serverSlugs) {
    try {
      const conn = await connectPlaygroundMcpClient({
        serverSlug,
        sessionId: input.sessionId,
        // The merged ToolSet is static for the stream — force the flat surface
        // (a discovery handshake could never add tools mid-stream) and scope
        // every tool to the grant's ceiling, read-only.
        exposure: ["flat"],
        readOnlyToolsOnly: true,
        apiKeyId: input.grantId,
        locale: input.locale,
      });
      connected.push({ conn, serverSlug });
    } catch (err) {
      log.warn({ err, serverSlug }, "endpoint chat: skipping endpoint that failed to connect");
    }
  }
  if (connected.length === 0) {
    throw new Error("no knowledge endpoint could be connected for this grant");
  }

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
  return {
    tools,
    instructions,
    firstMcpServerId: connected[0]?.conn.mcpServerId ?? null,
    closeAll: () => Promise.all(connected.map(({ conn }) => conn.close().catch(() => {}))),
  };
}

/** Run the endpoint's model over its grant-scoped tools, streaming the answer. */
export async function runEndpointChat(input: RunEndpointChatInput): Promise<Response> {
  const surface = await buildEndpointChatToolSurface({
    grantId: input.grantId,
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
          phase: "mcp-chat-synth",
          mcpServerId: surface.firstMcpServerId,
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

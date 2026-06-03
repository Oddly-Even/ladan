/**
 * `/api/mcp-playground/chat` — operator-only streaming chat that wires a
 * picked completion model to an MCP server's tools, so operators can see how
 * a real LLM host drives the server (tool selection + answer synthesis), not
 * just hand-fill one tool at a time. Complements the per-tool Test dialog.
 *
 * Not localized (machine route, no `[locale]` prefix). Auth is the operator
 * session via `requireCanApi` — same gate as the playground server actions.
 * The MCP tools run through the shared in-memory transport (`caller: null`),
 * identical to the per-tool playground, so behaviour matches the wire incl.
 * unified-server tool discovery.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import {
  convertToModelMessages,
  stepCountIs,
  streamText,
  type ModelMessage,
  type UIMessage,
} from "ai";
import { requireCanApi } from "@/lib/auth/authz";
import { resolveCompletionModel, chatModelForCredential } from "@/lib/llm/chat-model";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { connectPlaygroundMcpClient } from "@/lib/mcp/tools/playground-mcp-client";
import {
  buildAiSdkToolsFromDefs,
  listToolsSafe,
  type McpToolDef,
} from "@/lib/mcp/chat/mcp-tools-adapter";
import { loadDiscoverySettings } from "@/lib/mcp/discovery";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const log = logger.child({ component: "mcp-playground-chat" });

const BodySchema = z.object({
  serverSlug: z.string().min(1),
  completionModelId: z.string().uuid(),
  /** Shared playground session id, so files ingested in the session are visible. */
  sessionId: z.string().min(1),
  /** UI messages from `useChat`; validated structurally by `convertToModelMessages`. */
  messages: z.array(z.unknown()),
  /**
   * Files the operator attached in the composer, already staged via
   * `/api/uploads`. Handed to the model as URLs so IT ingests them with the
   * server's own tool — we never ingest server-side (mirrors the wire flow).
   */
  attachments: z.array(z.object({ name: z.string(), url: z.string().url() })).optional(),
});

/** Cap the agentic loop so a misbehaving model can't run tools indefinitely.
 * Higher than a one-shot call: a gateway with discovery needs search_tools +
 * load_tools steps before it even reaches the real tools. */
const MAX_STEPS = 12;

/**
 * Default host system prompt. A real grounded chat host instructs the model to
 * answer from the server's tools rather than its own knowledge — without this,
 * a capable model just answers from memory and never calls a tool, which makes
 * the preview useless for validating the tools. English (machine instruction,
 * out of i18n scope, like tool descriptions); the model still replies in the
 * user's language.
 */
const SYSTEM_PROMPT =
  "You are a test client for an MCP server whose tools retrieve a specific organization's own " +
  "knowledge and services. Answer the user by USING THE AVAILABLE TOOLS to look things up — do " +
  "not rely on your own prior knowledge for questions about specific topics, places, people, " +
  "documents, or services. Call the most relevant tool before answering and base your answer on " +
  "what it returns; if the tools return nothing useful, say so plainly instead of inventing facts. " +
  "Only skip tools for pure chit-chat (greetings, thanks). " +
  "If the only tools available are `search_tools` and `load_tools`, the real tools are hidden " +
  "behind discovery: call `search_tools` with keywords to find relevant tools, then `load_tools` " +
  "with their exact names to enable them, and only then call them. " +
  "When a tool returns a linked resource (a reusable URI), you may pass that same URI to other " +
  "tools that accept URLs — e.g. to make an already-uploaded file available to a different tool — " +
  "instead of asking the user to upload it again.";

/**
 * Fold attached staging URLs into the latest user turn as an instruction to
 * ingest them with the server's own tool. Appended to the existing user message
 * (not a new turn) so providers that require alternating roles stay happy.
 */
function appendAttachmentNote(
  modelMessages: ModelMessage[],
  attachments: Array<{ name: string; url: string }> | undefined,
): void {
  if (!attachments || attachments.length === 0) return;
  const note =
    `The user attached ${attachments.length} file(s). Ingest them with the appropriate tool ` +
    `before answering, using these URLs:\n` +
    attachments.map((a) => `- ${a.name}: ${a.url}`).join("\n");

  const last = modelMessages[modelMessages.length - 1];
  if (last && last.role === "user") {
    if (typeof last.content === "string") {
      last.content = `${last.content}\n\n${note}`;
    } else {
      last.content.push({ type: "text", text: `\n\n${note}` });
    }
  } else {
    modelMessages.push({ role: "user", content: note });
  }
}

export async function POST(request: Request) {
  const { denied } = await requireCanApi("manage", "McpServer");
  if (denied) return denied;

  const parsed = BodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid request body" }, { status: 400 });
  }
  const { serverSlug, completionModelId, sessionId, messages, attachments } = parsed.data;

  const resolved = await resolveCompletionModel(completionModelId);
  const cred = await loadProviderCredential(resolved.providerCredentialId);
  if (!cred) {
    return NextResponse.json({ error: "provider credential not found" }, { status: 404 });
  }
  const model = chatModelForCredential(cred, resolved.modelName);

  // Connect in *discovery* mode so a gateway runs the real search_tools /
  // load_tools flow (and those calls show up in the chat). The live tool list
  // starts as just those meta-tools (+ pinned); it grows as the model loads.
  const connection = await connectPlaygroundMcpClient({ serverSlug, sessionId, flatten: false });
  const liveDefs = await listToolsSafe(connection.client);
  const discovery = await loadDiscoverySettings(connection.mcpServerId);

  // With discovery on, the hidden tools aren't in the live list yet, but the AI
  // SDK needs every tool defined up front (`activeTools` can only *narrow* the
  // set). Enumerate the full catalog via a throwaway flattened connection, union
  // it with the live meta-tools, and gate visibility per step with `activeTools`.
  let toolDefs: McpToolDef[] = liveDefs;
  let activeTools: string[] | undefined;
  if (discovery) {
    const flat = await connectPlaygroundMcpClient({ serverSlug, sessionId, flatten: true });
    const catalog = await listToolsSafe(flat.client);
    await flat.close();
    const byName = new Map<string, McpToolDef>();
    for (const def of [...liveDefs, ...catalog])
      if (!byName.has(def.name)) byName.set(def.name, def);
    toolDefs = [...byName.values()];
    activeTools = liveDefs.map((d) => d.name);
  }
  const tools = buildAiSdkToolsFromDefs(connection.client, toolDefs);

  const modelMessages = await convertToModelMessages(messages as UIMessage[]);
  appendAttachmentNote(modelMessages, attachments);

  const startedAt = Date.now();
  const result = streamText({
    model,
    system: SYSTEM_PROMPT,
    tools,
    activeTools,
    // Re-read the live tool list before each step: once the model calls
    // load_tools, the newly enabled tools become active and callable.
    prepareStep: discovery
      ? async () => ({ activeTools: (await listToolsSafe(connection.client)).map((d) => d.name) })
      : undefined,
    stopWhen: stepCountIs(MAX_STEPS),
    messages: modelMessages,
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
          mcpServerId: connection.mcpServerId,
          mcpSessionId: sessionId,
        },
      });
      await connection.close();
    },
    onError: async ({ error }) => {
      log.error({ err: error }, "mcp playground chat stream error");
      await connection.close();
    },
  });

  return result.toUIMessageStreamResponse();
}

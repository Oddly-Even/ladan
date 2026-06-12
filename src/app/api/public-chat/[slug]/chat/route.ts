/**
 * `POST /api/public-chat/[slug]/chat` — public, streaming chat for a published
 * completion endpoint. Gated by a session token (minted by `.../session`) that
 * is bound to this slug. Runs the endpoint's model over the knowledge its
 * grant scopes (read-only) via the shared `runEndpointChat`. CORS-open: the bearer token is
 * the gate, same posture as the MCP routes.
 *
 * Cost control: each token is capped to the endpoint's `chatMaxPerSession` turns
 * over its lifetime. All validation runs BEFORE any MCP connection opens.
 */
import { z } from "zod";
import { convertToModelMessages, type ModelMessage, type UIMessage } from "ai";
import { resolveCompletionEndpointBySlug } from "@/lib/completion-endpoints/store";
import { verifyPublicChatToken } from "@/lib/completion-endpoints/token";
import { checkRateLimit } from "@/lib/rate-limit";
import { runEndpointChat } from "@/lib/completion-endpoints/chat-runner";
import { resolveCompletionModel, chatModelForCredential } from "@/lib/llm/chat-model";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { loadConfig } from "@/lib/config";
import { withMcpCors, mcpJsonError, mcpOptionsResponse } from "@/lib/mcp/cors";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const log = logger.child({ component: "public-chat" });

const BodySchema = z.object({
  messages: z.array(z.unknown()),
  attachments: z.array(z.object({ name: z.string(), url: z.string().url() })).optional(),
});

function bearerToken(request: Request): string | null {
  const match = /^Bearer\s+(.+)$/i.exec((request.headers.get("authorization") ?? "").trim());
  return match?.[1] ?? null;
}

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;

  const token = bearerToken(request);
  const claims = token ? verifyPublicChatToken(token) : null;
  if (!claims || claims.endpointSlug !== slug) {
    return mcpJsonError(401, { error: "invalid or expired session" });
  }

  const ep = await resolveCompletionEndpointBySlug(slug);
  if (!ep || !ep.row.enabled) return mcpJsonError(404, { error: "endpoint not found" });

  // Per-token cost cap over the token's remaining lifetime.
  const ttlLeft = Math.max(60, Math.ceil((claims.expiresAt - Date.now()) / 1000));
  const rl = await checkRateLimit(`pubchat:turn:${claims.sessionId}`, {
    limit: ep.row.chatMaxPerSession,
    windowSeconds: ttlLeft,
  });
  if (!rl.ok) return mcpJsonError(429, { error: "session limit reached" });

  const parsed = BodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return mcpJsonError(400, { error: "invalid request body" });

  // Convert (and thereby validate) BEFORE opening any MCP connection.
  let modelMessages: ModelMessage[];
  try {
    modelMessages = await convertToModelMessages(parsed.data.messages as UIMessage[]);
  } catch {
    return mcpJsonError(400, { error: "invalid messages" });
  }

  let resolved: Awaited<ReturnType<typeof resolveCompletionModel>>;
  try {
    resolved = await resolveCompletionModel(ep.row.completionModelId);
  } catch (err) {
    log.error({ err }, "public chat: pinned model unavailable");
    return mcpJsonError(502, { error: "endpoint backend unavailable" });
  }
  const cred = await loadProviderCredential(resolved.providerCredentialId);
  if (!cred) return mcpJsonError(502, { error: "endpoint backend unavailable" });
  const model = chatModelForCredential(cred, resolved.modelName);

  try {
    const response = await runEndpointChat({
      model,
      resolved,
      grantId: ep.grantId,
      endpointModels: ep.row,
      sessionId: claims.sessionId,
      modelMessages,
      attachments: parsed.data.attachments,
      locale: loadConfig().MCP_DEFAULT_LOCALE,
    });
    return withMcpCors(response);
  } catch (err) {
    log.error({ err }, "public chat: failed to start endpoint chat");
    return mcpJsonError(502, { error: "endpoint backend unavailable" });
  }
}

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

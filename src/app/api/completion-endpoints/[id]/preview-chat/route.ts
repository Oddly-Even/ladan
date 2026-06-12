/**
 * `POST /api/completion-endpoints/[id]/preview-chat` — operator-only preview of
 * a completion endpoint. Same streamed UIMessage shape as the public route, but
 * gated by the operator session (`requireCanApi`) instead of a session token,
 * so admins can test an endpoint from the admin UI before sharing its slug.
 * Resolves the endpoint by id and runs the shared `runEndpointChat`.
 */
import { z } from "zod";
import { convertToModelMessages, type ModelMessage, type UIMessage } from "ai";
import { NextResponse } from "next/server";
import { requireCanApi } from "@/lib/auth/authz";
import { resolveCompletionEndpointById } from "@/lib/completion-endpoints/store";
import { runEndpointChat } from "@/lib/completion-endpoints/chat-runner";
import { resolveCompletionModel, chatModelForCredential } from "@/lib/llm/chat-model";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const log = logger.child({ component: "endpoint-preview-chat" });

const BodySchema = z.object({
  sessionId: z.string().min(1),
  messages: z.array(z.unknown()),
  attachments: z.array(z.object({ name: z.string(), url: z.string().url() })).optional(),
});

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { denied } = await requireCanApi("manage", "CompletionEndpoint");
  if (denied) return denied;

  const { id } = await params;
  const ep = await resolveCompletionEndpointById(id);
  if (!ep) return NextResponse.json({ error: "endpoint not found" }, { status: 404 });

  const parsed = BodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: "invalid request body" }, { status: 400 });

  let modelMessages: ModelMessage[];
  try {
    modelMessages = await convertToModelMessages(parsed.data.messages as UIMessage[]);
  } catch {
    return NextResponse.json({ error: "invalid messages" }, { status: 400 });
  }

  let resolved: Awaited<ReturnType<typeof resolveCompletionModel>>;
  try {
    resolved = await resolveCompletionModel(ep.row.completionModelId);
  } catch (err) {
    log.error({ err }, "preview chat: pinned model unavailable");
    return NextResponse.json({ error: "endpoint backend unavailable" }, { status: 502 });
  }
  const cred = await loadProviderCredential(resolved.providerCredentialId);
  if (!cred) return NextResponse.json({ error: "endpoint backend unavailable" }, { status: 502 });
  const model = chatModelForCredential(cred, resolved.modelName);

  try {
    return await runEndpointChat({
      model,
      resolved,
      grantId: ep.grantId,
      endpointModels: ep.row,
      sessionId: parsed.data.sessionId,
      modelMessages,
      attachments: parsed.data.attachments,
      locale: loadConfig().MCP_DEFAULT_LOCALE,
    });
  } catch (err) {
    log.error({ err }, "preview chat: failed to start endpoint chat");
    return NextResponse.json({ error: "endpoint backend unavailable" }, { status: 502 });
  }
}

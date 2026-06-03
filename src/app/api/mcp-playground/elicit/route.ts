/**
 * `/api/mcp-playground/elicit` — the browser's answer to a `data-elicitation`
 * prompt raised mid-stream by `/api/mcp-playground/chat`. Resolves the parked
 * server-side promise (see `elicitation-registry`) so the in-memory MCP
 * client's `elicitation/create` handler returns and the tool result flows back
 * into the model's stream.
 *
 * Not localized (machine route). Same operator gate as the chat route.
 */
import { NextResponse } from "next/server";
import { z } from "zod";
import type { ElicitResult } from "@modelcontextprotocol/sdk/types.js";
import { requireCanApi } from "@/lib/auth/authz";
import { resolvePendingElicitation } from "@/lib/mcp/chat/elicitation-registry";

export const dynamic = "force-dynamic";

const BodySchema = z.object({
  sessionId: z.string().min(1),
  elicitationId: z.string().min(1),
  action: z.enum(["accept", "decline", "cancel"]),
  /** Present only for `accept`: the submitted form fields (e.g. `{ choice }`). */
  content: z
    .record(z.string(), z.union([z.string(), z.number(), z.boolean(), z.array(z.string())]))
    .optional(),
});

export async function POST(request: Request) {
  const { denied } = await requireCanApi("manage", "McpServer");
  if (denied) return denied;

  const parsed = BodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: "invalid request body" }, { status: 400 });
  }
  const { sessionId, elicitationId, action, content } = parsed.data;

  const result: ElicitResult =
    action === "accept" ? { action: "accept", content: content ?? {} } : { action };

  // `resolved: false` means the prompt already settled (answered, expired, or
  // the stream ended) — the UI treats that as a no-op.
  const resolved = resolvePendingElicitation(sessionId, elicitationId, result);
  return NextResponse.json({ resolved });
}

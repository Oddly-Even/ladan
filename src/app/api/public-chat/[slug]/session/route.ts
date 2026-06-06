/**
 * `POST /api/public-chat/[slug]/session` — mint a short-lived session token for
 * a published completion endpoint. Browser-callable (CORS-open). 404 unless the
 * endpoint exists and is enabled. Gated by a per-IP rate limit and, when the
 * endpoint has a Turnstile secret configured, a Turnstile check. The token pins
 * the endpoint, so `.../chat` can trust it. See src/lib/completion-endpoints/*.
 */
import { resolveCompletionEndpointBySlug } from "@/lib/completion-endpoints/store";
import { clientIpFromRequest } from "@/lib/audit/source-ip";
import { checkRateLimit } from "@/lib/completion-endpoints/rate-limit";
import { verifyTurnstile } from "@/lib/completion-endpoints/turnstile";
import { mintPublicChatToken } from "@/lib/completion-endpoints/token";
import { withMcpCors, mcpJsonError, mcpOptionsResponse } from "@/lib/mcp/cors";

export const dynamic = "force-dynamic";

export async function POST(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const ep = await resolveCompletionEndpointBySlug(slug);
  if (!ep || !ep.row.enabled) return mcpJsonError(404, { error: "endpoint not found" });

  const body = (await request.json().catch(() => ({}))) as { turnstileToken?: string };

  const ip = clientIpFromRequest(request) ?? "unknown";
  const rl = await checkRateLimit(`pubchat:mint:${slug}:${ip}`, {
    limit: ep.row.rateLimitPerIp,
    windowSeconds: ep.row.rateLimitWindowSeconds,
  });
  if (!rl.ok) return mcpJsonError(429, { error: "rate limited" });

  if (ep.turnstileSecret) {
    const ok = await verifyTurnstile(
      ep.turnstileSecret,
      body.turnstileToken,
      clientIpFromRequest(request),
      ep.row.turnstileExpectedHostname,
    );
    if (!ok) return mcpJsonError(403, { error: "human verification failed" });
  }

  const { token, payload } = mintPublicChatToken({
    endpointId: ep.row.id,
    endpointSlug: ep.row.slug,
    ttlSeconds: ep.row.sessionTtlSeconds,
  });

  return withMcpCors(
    new Response(
      JSON.stringify({
        token,
        expiresAt: payload.expiresAt,
        turnstileSitekey: ep.row.turnstileSitekey ?? undefined,
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
  );
}

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

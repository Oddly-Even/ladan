/**
 * `POST /api/public-chat/[slug]/session` — mint a short-lived session token for
 * a published completion endpoint. Browser-callable (CORS-open). 404 unless the
 * endpoint exists and is enabled. Gated by a per-IP rate limit and, when the
 * endpoint opts into Turnstile, a Turnstile check against the deployment-wide
 * keys (TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY). A rejected/missing token
 * gets a 403 whose body carries `turnstileSitekey`, so a client can render the
 * widget and retry the mint with `turnstileToken`. The token pins the endpoint,
 * so `.../chat` can trust it. See src/lib/completion-endpoints/*.
 */
import { resolveCompletionEndpointBySlug } from "@/lib/completion-endpoints/store";
import { clientIpFromRequest } from "@/lib/audit/source-ip";
import { checkRateLimit } from "@/lib/rate-limit";
import { turnstileConfig, verifyTurnstile } from "@/lib/completion-endpoints/turnstile";
import { mintPublicChatToken } from "@/lib/completion-endpoints/token";
import { withMcpCors, mcpJsonError, mcpOptionsResponse } from "@/lib/mcp/cors";
import { loadConfig } from "@/lib/config";
import { defaultInstanceLocale } from "@/lib/instance-settings/defaults";
import { resolveInstanceSettings } from "@/lib/instance-settings/resolve";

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

  if (ep.row.turnstileEnabled) {
    const turnstile = turnstileConfig();
    // Fail closed: an endpoint that requires Turnstile must not silently go
    // unprotected because the deployment lost its keys.
    if (!turnstile) return mcpJsonError(503, { error: "turnstile not configured" });
    const ok = await verifyTurnstile(
      turnstile.secret,
      body.turnstileToken,
      clientIpFromRequest(request),
    );
    if (!ok) {
      return withMcpCors(
        new Response(
          JSON.stringify({
            error: "human verification required",
            turnstileSitekey: turnstile.sitekey,
          }),
          { status: 403, headers: { "content-type": "application/json" } },
        ),
      );
    }
  }

  const { token, payload } = mintPublicChatToken({
    endpointId: ep.row.id,
    endpointSlug: ep.row.slug,
    ttlSeconds: ep.row.sessionTtlSeconds,
  });

  // Resident-facing branding so the chat client can render the instance's name,
  // greeting, accent, and logo. Resolved in the deployment default language; the
  // logo URL is absolute (clients call this cross-origin).
  const branding = await resolveInstanceSettings(defaultInstanceLocale());

  return withMcpCors(
    new Response(
      JSON.stringify({
        token,
        expiresAt: payload.expiresAt,
        branding: {
          displayName: branding.chatDisplayName,
          welcome: branding.welcomeMessage,
          accentColor: branding.accentColor,
          logoUrl: branding.logoUrl ? `${loadConfig().PUBLIC_BASE_URL}${branding.logoUrl}` : null,
        },
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      },
    ),
  );
}

export function OPTIONS(): Response {
  return mcpOptionsResponse();
}

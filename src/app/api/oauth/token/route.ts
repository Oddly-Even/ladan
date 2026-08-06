/**
 * Token endpoint of the embedded authorization server (RFC 6749 §3.2,
 * jwt-bearer grant per RFC 7523): the requesting app POSTs an IdP-issued
 * ID-JAG assertion and receives a Ladan-signed access token audience-
 * restricted to one `enterprise_oauth`-mode MCP server.
 *
 * Advertised via `token_endpoint` in `/.well-known/oauth-authorization-server`.
 * Errors are RFC 6749 §5.2 JSON bodies. Every successful mint is audited
 * (`oauth.token.issue`) — Ladan audits all credential events.
 */
import { eq } from "drizzle-orm";

import { idJagTrustedIssuer, validateIdJag } from "@/lib/auth/as/idjag";
import { mintAccessToken } from "@/lib/auth/as/mint";
import {
  httpStatusForTokenError,
  IdJagValidationError,
  type TokenEndpointErrorCode,
} from "@/lib/auth/as/types";
import { resolveEffectiveScopes } from "@/lib/auth/oauth/resolve-scopes";
import { recordAudit } from "@/lib/audit/recorder";
import { auditSourceIp, clientIpFromRequest } from "@/lib/audit/source-ip";
import { loadConfig } from "@/lib/config";
import { db } from "@/lib/db/client";
import { mcpServer } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import { mcpEndpointFor } from "@/lib/mcp/mcp-servers";
import { audienceForChannel, listSsoChannelRefs } from "@/lib/runtime/resolve";
import { checkRateLimit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const JWT_BEARER_GRANT = "urn:ietf:params:oauth:grant-type:jwt-bearer";

export async function POST(request: Request): Promise<Response> {
  const config = loadConfig();
  if (!idJagTrustedIssuer()) {
    return new Response("Enterprise-managed authorization not configured on this deployment", {
      status: 404,
    });
  }

  // Per-IP fixed window. Fail-closed by design: a token endpoint that can't
  // check its limits should not mint. Unknown IP (no trusted proxy) shares
  // one bucket — acceptable for a low-volume credential endpoint.
  const ip = clientIpFromRequest(request) ?? "unknown";
  const rate = await checkRateLimit(`astoken:${ip}`, { limit: 30, windowSeconds: 60 });
  if (!rate.ok) {
    return Response.json(
      { error: "invalid_request", error_description: "rate limit exceeded" },
      { status: 429, headers: { "cache-control": "no-store" } },
    );
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return tokenError("invalid_request", "body must be application/x-www-form-urlencoded");
  }
  const grantType = str(form, "grant_type");
  const assertion = str(form, "assertion");
  const clientId = str(form, "client_id");
  if (grantType !== JWT_BEARER_GRANT) {
    return tokenError("unsupported_grant_type", `grant_type must be ${JWT_BEARER_GRANT}`);
  }
  if (!assertion) return tokenError("invalid_request", "missing `assertion` parameter");
  if (!clientId) return tokenError("invalid_request", "missing `client_id` parameter");

  try {
    const idJag = await validateIdJag({ assertion, clientId });

    // Resolve the assertion's `resource` to an SSO surface whose audience
    // matches — same audience derivation as the resource-server verifier
    // (`OAUTH_AUDIENCE` global override, else the resource's own URL), so mint
    // and verify can never disagree. Two families are eligible: enterprise_oauth
    // service channels (the runtime endpoints an integration installs) and the
    // legacy enterprise_oauth `mcp_server` rows.
    const channels = await listSsoChannelRefs();
    const channelTarget = channels.find((c) => audienceForChannel(c.channelRef) === idJag.resource);
    const rows = channelTarget
      ? []
      : await db
          .select({
            slug: mcpServer.slug,
            id: mcpServer.id,
            requiredScopes: mcpServer.requiredScopes,
          })
          .from(mcpServer)
          .where(eq(mcpServer.authMode, "enterprise_oauth"));
    const serverTarget = rows.find(
      (r) => (config.OAUTH_AUDIENCE ?? mcpEndpointFor(r.slug)) === idJag.resource,
    );
    if (!channelTarget && !serverTarget) {
      logger.warn({ resource: idJag.resource }, "as: no SSO surface for resource");
      throw new IdJagValidationError(
        "invalid_grant",
        "invalid_target: `resource` does not identify an enterprise-managed MCP surface on this deployment",
      );
    }
    const target = channelTarget
      ? {
          id: channelTarget.channelId,
          targetType: "service_channel" as const,
          // Channels carry no per-row scope override — the deployment default
          // is the requirement, matching `resolveRuntimeChannelForRequest`.
          requiredScopes: null,
        }
      : {
          id: serverTarget!.id,
          targetType: "mcp_server" as const,
          requiredScopes: serverTarget!.requiredScopes,
        };

    // Scope: the resource's effective scopes, narrowed by the assertion's
    // `scope` claim when the IdP downscoped. The intersection can be empty —
    // that mints a scopeless token, which the resource's scope gate then rejects
    // if it requires scopes (correct: the IdP granted less than required).
    const effective = resolveEffectiveScopes(target.requiredScopes, config.OAUTH_DEFAULT_SCOPES);
    const scopes =
      idJag.scopes === null
        ? effective
        : effective.length === 0
          ? idJag.scopes
          : effective.filter((s) => idJag.scopes!.includes(s));

    const minted = await mintAccessToken({
      sub: idJag.sub,
      audience: idJag.resource,
      clientId: idJag.clientId,
      scopes,
      idJagPayload: idJag.payload,
    });

    await recordAudit({
      action: "oauth.token.issue",
      actorKind: "mcp-user",
      actorRef: idJag.sub,
      targetType: target.targetType,
      targetId: target.id,
      params: {
        clientId: idJag.clientId,
        resource: idJag.resource,
        scopes,
        grantProfile: "id-jag",
      },
      result: "ok",
      sourceIp: auditSourceIp(request),
    });

    return Response.json(
      {
        access_token: minted.accessToken,
        token_type: "Bearer",
        expires_in: minted.expiresIn,
        scope: minted.scope,
      },
      { headers: { "cache-control": "no-store", pragma: "no-cache" } },
    );
  } catch (err) {
    if (err instanceof IdJagValidationError) {
      return tokenError(err.code, err.message);
    }
    logger.error(
      { err: err instanceof Error ? err.message : String(err) },
      "as: token endpoint failed",
    );
    return tokenError("invalid_request", "token request failed");
  }
}

function str(form: FormData, name: string): string | null {
  const v = form.get(name);
  return typeof v === "string" && v.length > 0 ? v : null;
}

function tokenError(code: TokenEndpointErrorCode, description: string): Response {
  return Response.json(
    { error: code, error_description: description },
    { status: httpStatusForTokenError(code), headers: { "cache-control": "no-store" } },
  );
}

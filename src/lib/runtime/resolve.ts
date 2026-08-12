/**
 * `channelRef` + credential → an authorized runtime surface.
 *
 * The counterpart of `resolveMcpServerForRequest` for derived endpoints. Both
 * feed the same transport shell (`src/lib/mcp/streamable-http-handler.ts`); the
 * difference is where the ceiling comes from. A configured endpoint looks up an
 * `mcp_server` row and accepts any mcp-surface grant. A channel resolves to
 * exactly one grant, and the bearer has to BE that grant.
 *
 * Derivation: `channel_ref` → `service_channel` → `api_key` → ceiling → tools.
 * The channel's `api_key_id` is uniquely indexed, so the middle step is total.
 *
 * Source: docs/runtime-endpoint.md.
 */
import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { apiKey, service, serviceChannel } from "@/lib/db/schema";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";
import { asIssuer } from "@/lib/auth/as/issuer";
import { verifyJwt } from "@/lib/auth/oauth/verify";
import { resolveEffectiveScopes } from "@/lib/auth/oauth/resolve-scopes";
import {
  OAuthVerificationError,
  type CallerIdentity,
  type DeploymentOAuthConfig,
  type OAuthVerificationErrorCode,
} from "@/lib/auth/oauth/types";
import {
  narrowCollectionCeilingForSubject,
  resolveApiKey,
  resolveApiKeyGrant,
  type ApiKeyCeiling,
} from "@/lib/auth/api-keys";
import { isValidChannelRef } from "./channel-ref";
import { runtimeEndpointFor, runtimeResourceMetadataUrlFor } from "./urls";
import type { RuntimeToolModels } from "./policy";
import { resolveServiceRuntimePolicy } from "@/lib/services/runtime-policy";

const BEARER_PREFIX = "Bearer ";

export type RuntimeChannelSuccess = {
  ok: true;
  channelId: string;
  channelRef: string;
  /** Owning service's slug — the human handle in tracing, logs, and tool scope copy. */
  serviceSlug: string;
  authMode: "api_key" | "enterprise_oauth" | "none";
  /**
   * The channel's grant. Present in `api_key` mode (the presented bearer).
   * Null in the other modes: the grant supplies the ceiling but is never the
   * wire credential — SSO's actor is the verified user, `none` has no actor.
   */
  apiKeyId: string | null;
  identity: CallerIdentity | null;
  keyCeiling: ApiKeyCeiling;
  models: RuntimeToolModels;
};

export type RuntimeChannelFailure = {
  ok: false;
  code: OAuthVerificationErrorCode;
  message: string;
  missingScopes?: string[];
  audience: string | null;
  resourceMetadataUrl: string | null;
};

export type RuntimeChannelResolution = RuntimeChannelSuccess | RuntimeChannelFailure;

/**
 * Unknown channel, wrong-grant bearer, and revoked bearer all return this exact
 * shape. A caller holding a valid grant for some OTHER channel must not be able
 * to tell "your token is wrong here" from "no such channel" — otherwise the
 * endpoint is an oracle enumerating which refs exist.
 */
function invalidToken(resourceMetadataUrl: string | null): RuntimeChannelFailure {
  return {
    ok: false,
    code: "invalid_token",
    message: "bearer not recognised for this channel",
    audience: null,
    resourceMetadataUrl,
  };
}

type ChannelRow = {
  channelId: string;
  channelRef: string;
  credentialMode: "api_key" | "enterprise_oauth" | "none";
  apiKeyId: string;
  requiredScopes: string[] | null;
  serviceId: string;
  serviceSlug: string;
  serviceArchivedAt: Date | null;
};

async function loadChannel(channelRef: string): Promise<ChannelRow | null> {
  if (!isValidChannelRef(channelRef)) return null;
  const [row] = await db
    .select({
      channelId: serviceChannel.id,
      channelRef: serviceChannel.channelRef,
      credentialMode: serviceChannel.credentialMode,
      apiKeyId: serviceChannel.apiKeyId,
      requiredScopes: serviceChannel.requiredScopes,
      serviceId: service.id,
      serviceSlug: service.slug,
      serviceArchivedAt: service.archivedAt,
    })
    .from(serviceChannel)
    .innerJoin(service, eq(service.id, serviceChannel.serviceId))
    .where(eq(serviceChannel.channelRef, channelRef))
    .limit(1);
  return row ?? null;
}

export async function resolveRuntimeChannelForRequest(
  channelRef: string,
  request: Request,
): Promise<RuntimeChannelResolution> {
  const channel = await loadChannel(channelRef);
  // An unknown ref names no resource, so there is no PRM document to point at.
  if (!channel) return invalidToken(null);
  // An archived service keeps its rows for audit but serves nothing.
  if (channel.serviceArchivedAt !== null) return invalidToken(null);

  const isSso = channel.credentialMode === "enterprise_oauth";
  const prmUrl = isSso ? runtimeResourceMetadataUrlFor(channel.channelRef) : null;

  // Anonymous public surface: no credential is required, and any presented
  // bearer is IGNORED rather than validated — an anonymous endpoint must not
  // double as a token-checking oracle. The channel's grant still supplies the
  // ceiling (it is the enforcement row), narrowed with no identity. Revoking
  // that grant is the kill switch: a revoked enforcement row serves nothing.
  if (channel.credentialMode === "none") {
    const [keyRow] = await db
      .select({ revokedAt: apiKey.revokedAt })
      .from(apiKey)
      .where(eq(apiKey.id, channel.apiKeyId))
      .limit(1);
    if (!keyRow || keyRow.revokedAt !== null) return invalidToken(null);
    const grant = await resolveApiKeyGrant(channel.apiKeyId);
    if (!grant) return invalidToken(null);
    const keyCeiling = await narrowCollectionCeilingForSubject(grant, grant.ceiling, null);
    return {
      ok: true,
      channelId: channel.channelId,
      channelRef: channel.channelRef,
      serviceSlug: channel.serviceSlug,
      authMode: "none",
      apiKeyId: null,
      identity: null,
      keyCeiling,
      models: await resolveServiceRuntimePolicy(channel.serviceId),
    };
  }

  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith(BEARER_PREFIX)) {
    return {
      ok: false,
      code: "missing_bearer",
      message: "missing Authorization: Bearer header",
      audience: isSso ? audienceForChannel(channel.channelRef) : null,
      resourceMetadataUrl: prmUrl,
    };
  }
  const token = header.slice(BEARER_PREFIX.length).trim();

  // WHICH models the tools run on is the SERVICE's policy (a service with no
  // policy row resolves to the deployment defaults). WHAT they may reach stays
  // the grant's ceiling, resolved separately below — the two never mix.
  const models = await resolveServiceRuntimePolicy(channel.serviceId);

  if (!isSso) {
    const resolved = await resolveApiKey(token);
    if (!resolved) return invalidToken(prmUrl);
    if (!resolved.surfaces.includes("mcp")) {
      return {
        ok: false,
        code: "insufficient_scope",
        message: "this grant's bearer is not valid on the MCP surface",
        audience: null,
        resourceMetadataUrl: prmUrl,
      };
    }
    // The tightening: a runtime URL serves ONE grant. A valid bearer for some
    // other grant is rejected with the same shape as a garbage token, so the
    // endpoint reveals nothing about which channel it belongs to.
    if (resolved.apiKeyId !== channel.apiKeyId) {
      logger.warn(
        { channelRef: channel.channelRef, presented: resolved.apiKeyId },
        "runtime: bearer is a valid grant, but not this channel's",
      );
      return invalidToken(prmUrl);
    }
    const grant = await resolveApiKeyGrant(resolved.apiKeyId);
    if (!grant) return invalidToken(prmUrl);
    // Machine-to-machine: no end-user identity, so ABAC narrowing falls back to
    // `unmappedUserAccess` exactly as on a configured api_key endpoint.
    const keyCeiling = await narrowCollectionCeilingForSubject(grant, grant.ceiling, null);
    return {
      ok: true,
      channelId: channel.channelId,
      channelRef: channel.channelRef,
      serviceSlug: channel.serviceSlug,
      authMode: "api_key",
      apiKeyId: resolved.apiKeyId,
      identity: null,
      keyCeiling,
      models,
    };
  }

  // enterprise_oauth: tokens minted by Ladan's embedded AS. The channel URL is
  // the audience, so a token issued for one channel cannot be replayed at
  // another. Key resolution short-circuits to the local JWKS in discovery.ts
  // (jwksUri stays null — no HTTP self-call).
  const config = loadConfig();
  const deploymentOauth: DeploymentOAuthConfig = {
    issuer: asIssuer(),
    jwksUri: null,
    audienceOverride: config.OAUTH_AUDIENCE ?? null,
    defaultScopes: config.OAUTH_DEFAULT_SCOPES,
    clockToleranceSeconds: config.OAUTH_CLOCK_TOLERANCE_SECONDS,
    rolesClaim: config.OAUTH_ROLES_CLAIM,
    groupsClaim: config.OAUTH_GROUPS_CLAIM,
  };
  const audience = audienceForChannel(channel.channelRef);
  // Same tri-state as configured endpoints: NULL inherits the deployment
  // default scopes, an explicit empty array means any valid token passes.
  const effectiveRequiredScopes = resolveEffectiveScopes(
    channel.requiredScopes,
    deploymentOauth.defaultScopes,
  );

  try {
    const identity = await verifyJwt({
      token,
      audience,
      effectiveRequiredScopes,
      config: deploymentOauth,
    });
    // The CHANNEL's grant is the backing ceiling — `mcp_server.grant_id` plays
    // no role here. Narrow it to what this verified end-user reaches.
    const grant = await resolveApiKeyGrant(channel.apiKeyId);
    const keyCeiling: ApiKeyCeiling = grant
      ? await narrowCollectionCeilingForSubject(grant, grant.ceiling, identity)
      : { collectionIds: [], capabilities: null };
    logger.info(
      { channelRef: channel.channelRef, sub: identity.sub, scopes: identity.scopes },
      "runtime: sso auth resolved",
    );
    return {
      ok: true,
      channelId: channel.channelId,
      channelRef: channel.channelRef,
      serviceSlug: channel.serviceSlug,
      authMode: "enterprise_oauth",
      // The grant is the ceiling's source, but it is never the wire credential
      // here — the verified user is the actor.
      apiKeyId: null,
      identity,
      keyCeiling,
      models,
    };
  } catch (err) {
    if (err instanceof OAuthVerificationError) {
      logger.warn(
        {
          channelRef: channel.channelRef,
          audience,
          code: err.code,
          missingScopes: err.missingScopes,
        },
        "runtime: sso auth rejected",
      );
      return {
        ok: false,
        code: err.code,
        message: err.message,
        ...(err.missingScopes.length > 0 ? { missingScopes: err.missingScopes } : {}),
        audience,
        resourceMetadataUrl: prmUrl,
      };
    }
    throw err;
  }
}

/**
 * The audience an SSO channel's tokens must carry. The deployment-wide
 * `OAUTH_AUDIENCE` override still wins when set (single-audience deployments),
 * otherwise every channel is its own resource.
 */
export function audienceForChannel(channelRef: string): string {
  return loadConfig().OAUTH_AUDIENCE ?? runtimeEndpointFor(channelRef);
}

/**
 * The channel a grant belongs to. Total for every service channel:
 * `service_channel.api_key_id` carries a global unique index, so a grant is a
 * channel of at most one service. Returns null for a standalone grant (one that
 * is not a service channel at all), which has no runtime URL.
 *
 * This is what lets the provisioners keep their `apiKeyId` signatures while
 * installing runtime URLs downstream.
 */
export async function findChannelForGrant(apiKeyId: string): Promise<{
  channelId: string;
  channelRef: string;
  credentialMode: "api_key" | "enterprise_oauth" | "none";
  serviceId: string;
  serviceSlug: string;
  serviceName: string;
} | null> {
  const [row] = await db
    .select({
      channelId: serviceChannel.id,
      channelRef: serviceChannel.channelRef,
      credentialMode: serviceChannel.credentialMode,
      serviceId: service.id,
      serviceSlug: service.slug,
      serviceName: service.name,
    })
    .from(serviceChannel)
    .innerJoin(service, eq(service.id, serviceChannel.serviceId))
    .where(eq(serviceChannel.apiKeyId, apiKeyId))
    .limit(1);
  return row ?? null;
}

/** Look up a channel's grant + credential mode by ref, for non-request callers. */
export async function loadRuntimeChannelByRef(channelRef: string): Promise<ChannelRow | null> {
  return loadChannel(channelRef);
}

/** Every enterprise_oauth channel, for the token endpoint's resource resolution. */
export async function listSsoChannelRefs(): Promise<
  { channelId: string; channelRef: string; apiKeyId: string }[]
> {
  return db
    .select({
      channelId: serviceChannel.id,
      channelRef: serviceChannel.channelRef,
      apiKeyId: serviceChannel.apiKeyId,
    })
    .from(serviceChannel)
    .where(eq(serviceChannel.credentialMode, "enterprise_oauth"));
}

/**
 * Channel rows for many grants in one query — the batched sibling of
 * `findChannelForGrant`, for surfaces that render a grant list (the access
 * matrix) and would otherwise fan out one lookup per row.
 */
export async function findChannelsForGrants(
  apiKeyIds: readonly string[],
): Promise<
  Map<
    string,
    {
      channelId: string;
      channelRef: string;
      credentialMode: "api_key" | "enterprise_oauth" | "none";
      serviceId: string;
      serviceSlug: string;
    }
  >
> {
  if (apiKeyIds.length === 0) return new Map();
  const rows = await db
    .select({
      apiKeyId: serviceChannel.apiKeyId,
      channelId: serviceChannel.id,
      channelRef: serviceChannel.channelRef,
      credentialMode: serviceChannel.credentialMode,
      serviceId: service.id,
      serviceSlug: service.slug,
    })
    .from(serviceChannel)
    .innerJoin(service, eq(service.id, serviceChannel.serviceId))
    .where(inArray(serviceChannel.apiKeyId, [...apiKeyIds]));
  return new Map(rows.map((r) => [r.apiKeyId, r]));
}

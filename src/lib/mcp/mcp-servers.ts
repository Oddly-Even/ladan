/**
 * Service layer for `mcp_server`. An MCP server is an independently-
 * addressable endpoint at `/mcp/{slug}` with its own auth mode (`api_key`,
 * `oauth`, or `none`). Endpoints are pure transport — every server is
 * template-backed (tools materialized from the template's parameter values at
 * request time). There are no per-row tool tables.
 *
 * api_key-mode servers accept any grant carrying the `mcp` surface — see
 * `src/lib/auth/api-keys.ts`. oauth-mode servers are authorized by JWTs
 * validated against `OAUTH_ISSUER` — see `src/lib/auth/oauth/`.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mcpServer, uploadedFile } from "@/lib/db/schema";
import { deleteAssetObjects, assetStorageKeysForFiles } from "@/lib/files/asset-store";
import { s3Storage } from "@/lib/files/storage";
import {
  narrowCollectionCeilingForSubject,
  resolveApiKey,
  resolveApiKeyGrant,
  type ApiKeyCeiling,
} from "@/lib/auth/api-keys";
import { loadConfig } from "@/lib/config";
import { getMcpTemplate } from "@/lib/mcp/templates/registry";
import {
  assertUniqueTemplateToolNames,
  resolveToolDescriptionOverridePolicy,
  toolNameForTemplateTool,
  validateToolDescriptionOverridesForTemplate,
} from "@/lib/mcp/templates/description-policy";
import {
  descriptionOverrideFor,
  mergeToolDescriptionOverride,
  parseToolOverrides,
  type McpToolOverrides,
} from "@/lib/mcp/tool-overrides";
import { addResourceTags } from "@/lib/resource-tags";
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
import { SYSTEM_TEMPLATE_IDS } from "@/lib/mcp/system-endpoints";
import { getSystemMount, type SystemMount } from "@/lib/mcp/system-mounts";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import type { DcatEndpointConfig } from "@/lib/dcat/endpoint-config";
import "@/mcp-templates";

export type McpServerRow = typeof mcpServer.$inferSelect;

export type McpServerPublic = McpServerRow & {
  mcpEndpoint: string;
};

/**
 * True for the code-seeded system endpoints (management, grounding). They're
 * deployment-wide infrastructure, not a grant's data endpoints, so the Access
 * grant page filters them out of the reachable-endpoint lists — except where
 * `grantReachesSystemEndpoint` says otherwise.
 */
export function isSystemEndpoint(s: { templateId: string | null }): boolean {
  return s.templateId != null && SYSTEM_TEMPLATE_IDS.has(s.templateId);
}

/**
 * Whether a grant's capability ceiling reaches a system endpoint's tool
 * surface. The management control plane is gated by the explicit-only
 * `management` capability, so a grant carrying it gets `/mcp/management` in
 * its reachable/effective/connect lists like any data endpoint. Grounding
 * stays internal: its tool kinds are un-bundled (every grant would pass a
 * capability check), and the endpoint exists only for paired chat surfaces.
 */
export function grantReachesSystemEndpoint(
  s: { templateId: string | null },
  capabilities: readonly Capability[] | null,
): boolean {
  return s.templateId === "management" && (capabilities?.includes("management") ?? false);
}

export type McpServerAuthInput =
  | { mode: "api_key" }
  | { mode: "oauth"; requiredScopes?: string[] | null; grantId?: string | null }
  | { mode: "enterprise_oauth"; requiredScopes?: string[] | null; grantId?: string | null }
  | { mode: "none" };

export function mcpEndpointFor(slug: string): string {
  const base = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  return `${base}/mcp/${slug}`;
}

function publicShape(row: McpServerRow): McpServerPublic {
  return { ...row, mcpEndpoint: mcpEndpointFor(row.slug) };
}

/**
 * Build the row's auth-related columns from the discriminated input. Both
 * modes leave secret material out of the row — api_key-mode is authorized
 * by separate `api_key` rows, oauth-mode by external JWTs.
 */
type AuthColumns = {
  authMode: "api_key" | "oauth" | "enterprise_oauth" | "none";
  requiredScopes: string[] | null;
  // Backing grant only applies in the oauth modes; cleared otherwise.
  grantId: string | null;
};

function buildAuthColumns(auth: McpServerAuthInput | undefined): AuthColumns {
  const mode = auth?.mode ?? "api_key";
  if (mode === "api_key") {
    return { authMode: "api_key", requiredScopes: null, grantId: null };
  }
  if (mode === "none") {
    return { authMode: "none", requiredScopes: null, grantId: null };
  }
  // oauth | enterprise_oauth share the scope + backing-grant columns; only
  // the accepted issuer differs (external IdP vs Ladan's embedded AS).
  return {
    authMode: mode,
    requiredScopes:
      auth && (auth.mode === "oauth" || auth.mode === "enterprise_oauth")
        ? (auth.requiredScopes ?? null)
        : null,
    grantId:
      auth && (auth.mode === "oauth" || auth.mode === "enterprise_oauth")
        ? (auth.grantId ?? null)
        : null,
  };
}

export type CreateMcpServerFromTemplateInput = {
  slug: string;
  name: string;
  templateId: string;
  parameterValues: Record<string, unknown>;
  toolOverrides?: McpToolOverrides;
  auth?: McpServerAuthInput;
};

/**
 * Create a template-backed MCP server. Parameter validation happens at the
 * action layer (which knows the template); this service just persists the
 * row. Inbound auth (api_key or oauth) is configured per-mode but no
 * secrets live on the row itself.
 */
export async function createMcpServerFromTemplate(
  input: CreateMcpServerFromTemplateInput,
): Promise<McpServerPublic> {
  const columns = buildAuthColumns(input.auth);
  const template = getMcpTemplate(input.templateId);
  if (template) assertUniqueTemplateToolNames(template, input.parameterValues);
  const toolOverrides = template
    ? validateToolDescriptionOverridesForTemplate(
        template,
        input.parameterValues,
        input.toolOverrides,
      )
    : parseToolOverrides(input.toolOverrides);
  const [row] = await db
    .insert(mcpServer)
    .values({
      slug: input.slug,
      name: input.name,
      ...columns,
      templateId: input.templateId,
      parameterValues: input.parameterValues,
      toolOverrides,
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  if (template?.tags?.length) {
    await addResourceTags(
      template.tags.map((tag) => ({
        resourceType: "mcp_server",
        resourceId: row.id,
        ...tag,
      })),
    );
  }
  return publicShape(row);
}

/**
 * Replace a template-backed server's parameter values. Caller is
 * responsible for validating against the template's schema. Invalidates the
 * materialize resolution cache so the next request sees the new values.
 */
export async function updateMcpServerParameters(
  slug: string,
  parameterValues: Record<string, unknown>,
  toolOverrides?: McpToolOverrides,
): Promise<McpServerPublic | null> {
  const patch: Partial<typeof mcpServer.$inferInsert> = { parameterValues };
  const existing = await loadMcpServerBySlug(slug);
  const template = existing?.templateId ? getMcpTemplate(existing.templateId) : null;
  // Runs `materialize` — so besides name uniqueness it also rejects a config
  // that enables a tool without its required model (materialize throws). This
  // is the backstop behind the per-tool toggles' client-side guard; keep it
  // throwing (don't wrap materialize in try/catch) or broken configs persist.
  if (template) assertUniqueTemplateToolNames(template, parameterValues);
  if (toolOverrides !== undefined) {
    patch.toolOverrides = template
      ? validateToolDescriptionOverridesForTemplate(template, parameterValues, toolOverrides)
      : parseToolOverrides(toolOverrides);
  }
  const [updated] = await db
    .update(mcpServer)
    .set(patch)
    .where(eq(mcpServer.slug, slug))
    .returning();
  if (!updated) return null;
  const { invalidateResolutionCache } = await import("./templates/materialize");
  invalidateResolutionCache(updated.id);
  return publicShape(updated);
}

/**
 * Swap a template-backed server's template (and parameter values) IN PLACE,
 * preserving the row id — so api-key scopes keyed by that id stay attached (a
 * delete + recreate would orphan them). Caller validates
 * `parameterValues` against the new template's schema.
 */
export async function updateMcpServerTemplate(
  slug: string,
  templateId: string,
  parameterValues: Record<string, unknown>,
  toolOverrides?: McpToolOverrides,
): Promise<McpServerPublic | null> {
  const patch: Partial<typeof mcpServer.$inferInsert> = { templateId, parameterValues };
  const template = getMcpTemplate(templateId);
  if (template) assertUniqueTemplateToolNames(template, parameterValues);
  if (toolOverrides !== undefined) {
    patch.toolOverrides = template
      ? validateToolDescriptionOverridesForTemplate(template, parameterValues, toolOverrides)
      : parseToolOverrides(toolOverrides);
  }
  const [updated] = await db
    .update(mcpServer)
    .set(patch)
    .where(eq(mcpServer.slug, slug))
    .returning();
  if (!updated) return null;
  const { invalidateResolutionCache } = await import("./templates/materialize");
  invalidateResolutionCache(updated.id);
  return publicShape(updated);
}

export async function updateTemplateToolDescriptionOverride(
  slug: string,
  toolName: string,
  override: {
    description?: string;
    source?: "generated" | "manual";
    generatedAt?: string;
    modelId?: string;
  },
): Promise<McpServerPublic | null> {
  const [existing] = await db
    .select({
      id: mcpServer.id,
      templateId: mcpServer.templateId,
      toolOverrides: mcpServer.toolOverrides,
    })
    .from(mcpServer)
    .where(eq(mcpServer.slug, slug))
    .limit(1);
  if (!existing) return null;
  if (!existing.templateId) {
    throw new Error("tool overrides are only supported on template-backed MCP servers");
  }

  const next = mergeToolDescriptionOverride(existing.toolOverrides, toolName, override);
  const [updated] = await db
    .update(mcpServer)
    .set({ toolOverrides: next })
    .where(eq(mcpServer.slug, slug))
    .returning();
  if (!updated) return null;
  const { invalidateResolutionCache } = await import("./templates/materialize");
  invalidateResolutionCache(updated.id);
  return publicShape(updated);
}

export async function listMcpServers(): Promise<McpServerPublic[]> {
  const rows = await db.select().from(mcpServer);
  return rows.map(publicShape);
}

export async function loadMcpServerBySlug(slug: string): Promise<McpServerPublic | null> {
  const [row] = await db.select().from(mcpServer).where(eq(mcpServer.slug, slug)).limit(1);
  return row ? publicShape(row) : null;
}

export async function loadMcpServerById(id: string): Promise<McpServerPublic | null> {
  const [row] = await db.select().from(mcpServer).where(eq(mcpServer.id, id)).limit(1);
  return row ? publicShape(row) : null;
}

/** Set or clear the endpoint's DCAT publishing config (`null` = surface off). */
export async function setMcpServerDcat(
  slug: string,
  config: DcatEndpointConfig | null,
): Promise<McpServerPublic | null> {
  const [updated] = await db
    .update(mcpServer)
    .set({ dcat: config })
    .where(eq(mcpServer.slug, slug))
    .returning();
  return updated ? publicShape(updated) : null;
}

export type UpdateMcpServerInput = {
  name?: string;
  /** Operator-facing free-text summary. Empty string clears it. */
  description?: string;
  /**
   * Patch the per-server OAuth scope requirements. Only meaningful when
   * the row's auth_mode is already 'oauth' — silently no-ops on
   * static_bearer rows so the action layer doesn't need to dispatch on
   * mode. Pass `null` to inherit OAUTH_DEFAULT_SCOPES; `[]` to disable
   * scope checking; a non-empty array to replace the default.
   */
  requiredScopes?: string[] | null;
  /** Change the auth mode (api_key | oauth | none). Omitted ⇒ unchanged. */
  auth?: McpServerAuthInput;
};

export async function updateMcpServer(
  slug: string,
  input: UpdateMcpServerInput,
): Promise<McpServerPublic | null> {
  const patch: Partial<typeof mcpServer.$inferInsert> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.description !== undefined) patch.description = input.description;
  if (input.auth !== undefined) {
    // An explicit auth block sets the mode (oauth scopes + backing grant) outright.
    const cols = buildAuthColumns(input.auth);
    patch.authMode = cols.authMode;
    patch.requiredScopes = cols.requiredScopes;
    patch.grantId = cols.grantId;
  } else if (input.requiredScopes !== undefined) {
    // Only honour scope edits on oauth-mode rows. Skip silently otherwise —
    // scopes on an api_key-mode server would be misleading (api_keys
    // authorize at the key level, not via JWT scope claims).
    const existing = await db
      .select({ authMode: mcpServer.authMode })
      .from(mcpServer)
      .where(eq(mcpServer.slug, slug))
      .limit(1);
    if (existing[0]?.authMode === "oauth" || existing[0]?.authMode === "enterprise_oauth") {
      patch.requiredScopes = input.requiredScopes;
    }
  }
  if (Object.keys(patch).length === 0) {
    return loadMcpServerBySlug(slug);
  }
  const [updated] = await db
    .update(mcpServer)
    .set(patch)
    .where(eq(mcpServer.slug, slug))
    .returning();
  return updated ? publicShape(updated) : null;
}

export async function deleteMcpServerBySlug(slug: string): Promise<string | null> {
  // `uploaded_file.mcp_server_id` is a soft reference since the runtime-channel
  // pivot (the id can be a `service_channel` id with no server row), so the old
  // FK cascade is an explicit purge here: rows in the transaction, S3 objects
  // best-effort after commit (mirrors `cleanupExpiredMcpFiles`).
  const [row] = await db
    .select({ id: mcpServer.id })
    .from(mcpServer)
    .where(eq(mcpServer.slug, slug))
    .limit(1);
  if (!row) return null;
  const files = await db
    .select({ id: uploadedFile.id, storageKey: uploadedFile.storageKey })
    .from(uploadedFile)
    .where(eq(uploadedFile.mcpServerId, row.id));
  const assetKeys = await assetStorageKeysForFiles(files.map((f) => f.id));

  await db.transaction(async (tx) => {
    await tx.delete(uploadedFile).where(eq(uploadedFile.mcpServerId, row.id));
    await tx.delete(mcpServer).where(eq(mcpServer.id, row.id));
  });

  await deleteAssetObjects(assetKeys);
  for (const f of files) {
    try {
      await s3Storage().delete(f.storageKey);
    } catch (err) {
      logger.warn(
        { err, storageKey: f.storageKey, mcpServerId: row.id },
        "mcp server delete: orphan s3 object (file row already purged)",
      );
    }
  }
  return row.id;
}

/**
 * Per-request auth resolution for the `/mcp/{slug}` route handler.
 * Dispatches by the row's `auth_mode`:
 *   - `api_key`: looks up the bearer in `api_key` (prefix-indexed, argon2-
 *     verified) and requires the grant's `mcp` surface — there is no
 *     per-server access check. On success returns `{ id, identity, apiKeyId,
 *     keyCeiling }` with the grant's (ABAC-narrowed) ceiling.
 *   - `oauth`: validates the JWT against the deployment's OAUTH_ISSUER
 *     (audience derived per-resource from PUBLIC_BASE_URL + slug, or the
 *     OAUTH_AUDIENCE override), then enforces the row's effective
 *     required scopes (NULL inherits OAUTH_DEFAULT_SCOPES). On success
 *     returns `{ id, identity, apiKeyId: null }`.
 *
 * Returns a typed failure (`{ ok: false, code, message, missingScopes? }`)
 * for every error path so the route can map to the right HTTP status +
 * `WWW-Authenticate` header per RFC 6750 / MCP authorization spec.
 */
export type ResolveMcpServerSuccess = {
  ok: true;
  id: string;
  slug: string;
  authMode: "api_key" | "oauth" | "enterprise_oauth" | "none";
  identity: CallerIdentity | null;
  /** Resolved `api_key.id` (api_key mode only). Null in oauth mode. */
  apiKeyId: string | null;
  /**
   * The resolved key's collection + capability ceiling (api_key mode only).
   * Null in oauth / none mode. Resolved once here so the per-request server
   * build can clamp retrieval collections + filter tools by capability without
   * re-querying. An unscoped/legacy key resolves to `{ collectionIds: null,
   * capabilities: null }` (both axes unrestricted).
   */
  keyCeiling: ApiKeyCeiling | null;
  /** Audience that the JWT was validated against (oauth only). */
  audience: string | null;
  /** Effective scopes the JWT had to carry (oauth only). */
  effectiveScopes: string[];
  /**
   * Set when the slug resolved to a code-registered system mount instead of an
   * `mcp_server` row — the route threads the mount's `resolveTools` +
   * `exposureFor` into the transport shell (a mount has no template to
   * materialize from).
   */
  mount?: SystemMount;
};

export type ResolveMcpServerFailure = {
  ok: false;
  code: OAuthVerificationErrorCode;
  message: string;
  missingScopes?: string[];
  /** Audience to include in `WWW-Authenticate.resource` (best-effort). */
  audience: string | null;
  /** Slug if the row was found, for PRM URL construction. */
  slug: string | null;
};

export type ResolveMcpServerResult = ResolveMcpServerSuccess | ResolveMcpServerFailure;

const BEARER_PREFIX = "Bearer ";

/**
 * The `api_key` bearer authentication a system mount runs — the same sequence
 * as an `api_key`-mode row's branch below (header → prefix probe + verify →
 * mcp-surface gate → cached grant load → machine-to-machine ABAC narrowing),
 * extracted because a mount has no row to hang the branch on. Also used by the
 * derived OpenWebUI-admin surface (`src/lib/mcp/openwebui-admin.ts`).
 */
export async function authenticateApiKeyBearer(
  request: Request,
  slug: string,
): Promise<{ ok: true; apiKeyId: string; keyCeiling: ApiKeyCeiling } | ResolveMcpServerFailure> {
  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith(BEARER_PREFIX)) {
    return {
      ok: false,
      code: "missing_bearer",
      message: "missing Authorization: Bearer header",
      audience: null,
      slug,
    };
  }
  const token = header.slice(BEARER_PREFIX.length).trim();
  const resolved = await resolveApiKey(token);
  if (!resolved) {
    return {
      ok: false,
      code: "invalid_token",
      message: "bearer not recognised or revoked",
      audience: null,
      slug,
    };
  }
  if (!resolved.surfaces.includes("mcp")) {
    return {
      ok: false,
      code: "insufficient_scope",
      message: "this grant's bearer is not valid on the MCP surface",
      audience: null,
      slug,
    };
  }
  const grant = await resolveApiKeyGrant(resolved.apiKeyId);
  if (!grant) {
    return {
      ok: false,
      code: "invalid_token",
      message: "bearer not recognised or revoked",
      audience: null,
      slug,
    };
  }
  const keyCeiling = await narrowCollectionCeilingForSubject(grant, grant.ceiling, null);
  return { ok: true, apiKeyId: resolved.apiKeyId, keyCeiling };
}

export async function resolveMcpServerForRequest(
  slug: string,
  request: Request,
): Promise<ResolveMcpServerResult> {
  // System mounts (management, grounding) resolve BEFORE the row lookup, so a
  // DB row can never shadow the control plane. A mount authenticates exactly
  // like an `api_key`-mode endpoint.
  const mount = getSystemMount(slug);
  if (mount) {
    const auth = await authenticateApiKeyBearer(request, slug);
    if (!auth.ok) return auth;
    return {
      ok: true,
      id: mount.surfaceId,
      slug: mount.slug,
      authMode: "api_key",
      identity: null,
      apiKeyId: auth.apiKeyId,
      keyCeiling: auth.keyCeiling,
      audience: null,
      effectiveScopes: [],
      mount,
    };
  }

  const [row] = await db
    .select({
      id: mcpServer.id,
      slug: mcpServer.slug,
      authMode: mcpServer.authMode,
      requiredScopes: mcpServer.requiredScopes,
      grantId: mcpServer.grantId,
    })
    .from(mcpServer)
    .where(eq(mcpServer.slug, slug))
    .limit(1);
  if (!row) {
    return {
      ok: false,
      code: "invalid_token",
      message: "unknown mcp server",
      audience: null,
      slug: null,
    };
  }

  if (row.authMode === "none") {
    // Fully open: no bearer required, no scopes, no identity. The route
    // handler still gets a success result so the rest of the pipeline
    // (audit, session bookkeeping) runs unchanged.
    return {
      ok: true,
      id: row.id,
      slug: row.slug,
      authMode: "none",
      identity: null,
      apiKeyId: null,
      keyCeiling: null,
      audience: null,
      effectiveScopes: [],
    };
  }

  const header = request.headers.get("authorization") ?? "";
  if (!header.startsWith(BEARER_PREFIX)) {
    return {
      ok: false,
      code: "missing_bearer",
      message: "missing Authorization: Bearer header",
      audience:
        row.authMode === "oauth" || row.authMode === "enterprise_oauth"
          ? audienceFor(row.slug)
          : null,
      slug: row.slug,
    };
  }
  const token = header.slice(BEARER_PREFIX.length).trim();

  if (row.authMode === "api_key") {
    const resolved = await resolveApiKey(token);
    if (!resolved) {
      return {
        ok: false,
        code: "invalid_token",
        message: "bearer not recognised or revoked",
        audience: null,
        slug: row.slug,
      };
    }
    // Surface gate: any api_key-mode endpoint accepts any grant whose bearer
    // is valid on the MCP surface — what the caller then SEES is the grant's
    // own collection/capability ceiling. provisioning/rest/chat-only keys are
    // rejected here.
    if (!resolved.surfaces.includes("mcp")) {
      return {
        ok: false,
        code: "insufficient_scope",
        message: "this grant's bearer is not valid on the MCP surface",
        audience: null,
        slug: row.slug,
      };
    }
    // One combined (and TTL-cached) load of everything the grant decides:
    // collection/capability ceiling + ABAC bindings. See resolveApiKeyGrant +
    // api-key-auth-cache.ts.
    const grant = await resolveApiKeyGrant(resolved.apiKeyId);
    if (!grant) {
      return {
        ok: false,
        code: "invalid_token",
        message: "bearer not recognised or revoked",
        audience: null,
        slug: row.slug,
      };
    }
    // Machine-to-machine: an api_key call carries no end-user identity. ABAC
    // bindings (if any) see no subject, so narrowing falls back to
    // `unmappedUserAccess`; a plain grant (no bindings) returns its ceiling
    // unchanged. End-user narrowing by verified identity happens on the
    // oauth path below.
    const narrowedCeiling = await narrowCollectionCeilingForSubject(grant, grant.ceiling, null);
    return {
      ok: true,
      id: row.id,
      slug: row.slug,
      authMode: "api_key",
      identity: null,
      apiKeyId: resolved.apiKeyId,
      keyCeiling: narrowedCeiling,
      audience: null,
      effectiveScopes: [],
    };
  }

  // oauth / enterprise_oauth mode. Enterprise servers accept tokens minted by
  // Ladan's embedded AS: same verifier, but the trusted issuer is the local
  // AS and key resolution goes through the local-JWKS short-circuit in
  // discovery.ts (jwksUri stays null — no HTTP self-call).
  const config = loadConfig();
  const isEnterprise = row.authMode === "enterprise_oauth";
  if (!isEnterprise && !config.OAUTH_ISSUER) {
    logger.warn(
      { slug: row.slug },
      "oauth: server is auth_mode='oauth' but OAUTH_ISSUER is unset — refusing call",
    );
    return {
      ok: false,
      code: "discovery_failed",
      message: "OAUTH_ISSUER is not configured on this deployment",
      audience: audienceFor(row.slug),
      slug: row.slug,
    };
  }
  const deploymentOauth: DeploymentOAuthConfig = {
    issuer: isEnterprise ? asIssuer() : config.OAUTH_ISSUER!,
    jwksUri: isEnterprise ? null : (config.OAUTH_JWKS_URI ?? null),
    audienceOverride: config.OAUTH_AUDIENCE ?? null,
    defaultScopes: config.OAUTH_DEFAULT_SCOPES,
    clockToleranceSeconds: config.OAUTH_CLOCK_TOLERANCE_SECONDS,
    rolesClaim: config.OAUTH_ROLES_CLAIM,
    groupsClaim: config.OAUTH_GROUPS_CLAIM,
  };
  const audience = deploymentOauth.audienceOverride ?? audienceFor(row.slug);
  const effectiveRequiredScopes = resolveEffectiveScopes(
    row.requiredScopes,
    deploymentOauth.defaultScopes,
  );
  logger.debug(
    {
      slug: row.slug,
      issuer: deploymentOauth.issuer,
      audience,
      audienceSource: deploymentOauth.audienceOverride ? "OAUTH_AUDIENCE" : "per-slug",
      effectiveRequiredScopes,
      scopeSource: row.requiredScopes === null ? "deployment-default" : "row-override",
    },
    "oauth: verifying inbound jwt",
  );

  try {
    const identity = await verifyJwt({
      token,
      audience,
      effectiveRequiredScopes,
      config: deploymentOauth,
    });
    logger.info(
      {
        slug: row.slug,
        sub: identity.sub,
        scopes: identity.scopes,
      },
      "oauth: auth resolved",
    );
    // End-user (subject) plane for OAuth: when the endpoint carries a backing
    // grant, narrow its collection ceiling to what the verified JWT identity's
    // role/group claims reach via the grant's ABAC bindings (no bindings ⇒ the
    // grant's full ceiling). No grant ⇒ unscoped (the whole corpus). The grant's
    // bearer is never presented here; it only supplies the ceiling + bindings.
    let keyCeiling: ApiKeyCeiling | null = null;
    if (row.grantId) {
      const grant = await resolveApiKeyGrant(row.grantId);
      if (grant) {
        keyCeiling = await narrowCollectionCeilingForSubject(grant, grant.ceiling, identity);
      }
    }
    return {
      ok: true,
      id: row.id,
      slug: row.slug,
      authMode: isEnterprise ? "enterprise_oauth" : "oauth",
      identity,
      apiKeyId: null,
      keyCeiling,
      audience,
      effectiveScopes: effectiveRequiredScopes,
    };
  } catch (err) {
    if (err instanceof OAuthVerificationError) {
      // The detailed log already fired in verify.ts; this one ties the
      // failure to the slug + audience the resolver decided on, which
      // verify.ts doesn't know about.
      logger.warn(
        { slug: row.slug, audience, code: err.code, missingScopes: err.missingScopes },
        "oauth: auth rejected",
      );
      return {
        ok: false,
        code: err.code,
        message: err.message,
        missingScopes: err.missingScopes.length > 0 ? err.missingScopes : undefined,
        audience,
        slug: row.slug,
      };
    }
    throw err;
  }
}

function audienceFor(slug: string): string {
  return mcpEndpointFor(slug);
}

/**
 * Caller credential context carrying the resolved api_key ceiling. Built by
 * the route handler from the resolved auth of the inbound request.
 */
export type McpCallerAccess = {
  /** Resolved api_key.id when the caller authenticated with an api key. */
  apiKeyId: string | null;
  /** OAuth identity (with scopes) when the caller authenticated via JWT. */
  identity: CallerIdentity | null;
  /**
   * The resolved key's collection + capability ceiling (api_key callers only).
   * Threaded from `resolveMcpServerForRequest` so the per-request server build
   * clamps retrieval collections + filters tools by capability without
   * re-querying. Null/absent ⇒ no key ceiling applies (oauth/none, or a
   * non-route caller like the playground that bypasses scope).
   */
  keyCeiling?: ApiKeyCeiling | null;
};

/**
 * List every oauth-mode server's slug + effective scopes. Used by the PRM
 * endpoints; isolated here so the resolution rule stays in one place.
 */
export async function listOAuthMcpServers(): Promise<
  Array<{
    slug: string;
    effectiveScopes: string[];
    audience: string;
    authMode: "oauth" | "enterprise_oauth";
  }>
> {
  const config = loadConfig();
  const defaultScopes = config.OAUTH_DEFAULT_SCOPES;
  const audienceOverride = config.OAUTH_AUDIENCE ?? null;
  const rows = await db
    .select({
      slug: mcpServer.slug,
      requiredScopes: mcpServer.requiredScopes,
      authMode: mcpServer.authMode,
    })
    .from(mcpServer)
    .where(inArray(mcpServer.authMode, ["oauth", "enterprise_oauth"]));
  return rows.map((r) => ({
    slug: r.slug,
    effectiveScopes: resolveEffectiveScopes(r.requiredScopes, defaultScopes),
    audience: audienceOverride ?? audienceFor(r.slug),
    authMode: r.authMode as "oauth" | "enterprise_oauth",
  }));
}

/**
 * The oauth-mode endpoints that use this grant as their backing scope
 * (`mcp_server.grant_id`). Drives the grant page's hint that its ABAC bindings
 * only take effect once the grant backs such an endpoint. Empty ⇒ the bindings
 * are configured but dormant.
 */
export async function listOAuthServersBackedByGrant(
  grantId: string,
): Promise<{ slug: string; name: string }[]> {
  return db
    .select({ slug: mcpServer.slug, name: mcpServer.name })
    .from(mcpServer)
    .where(
      and(
        inArray(mcpServer.authMode, ["oauth", "enterprise_oauth"]),
        eq(mcpServer.grantId, grantId),
      ),
    )
    .orderBy(mcpServer.name);
}

/**
 * Find the unique file-workbench MCP server registered in this deployment.
 * Used by the `/api/files` admin-bearer path to auto-route uploads when no
 * `X-Mcp-Server` header and no `FILE_STORAGE_DEFAULT_SERVER_SLUG` env are
 * present — single-tenant deployments (1 file-workbench server) get the
 * "truly generic" storage experience; multi-server deployments must
 * explicitly disambiguate.
 *
 * Returns `{ count, slug }` where `count` is 0 / 1 / "many" so callers
 * can emit a precise error message.
 */
export async function findUniqueTemplateServer(
  templateId: string,
): Promise<{ count: 0 } | { count: 1; slug: string } | { count: "many" }> {
  const rows = await db
    .select({ slug: mcpServer.slug })
    .from(mcpServer)
    .where(eq(mcpServer.templateId, templateId))
    .limit(2);
  if (rows.length === 0) return { count: 0 };
  if (rows.length === 1) return { count: 1, slug: rows[0]!.slug };
  return { count: "many" };
}

/**
 * Display-only summary of the tool surface exposed by a template-backed
 * server (the template's materialize output). Use this for list-view
 * summaries; for actual tool registration on an `McpServer` instance, use
 * `getToolsForMcpServer` from `tool-registry.ts`.
 */
export async function listToolNamesForMcpServer(server: {
  id: string;
  templateId: string | null;
  parameterValues: Record<string, unknown> | null;
}): Promise<string[]> {
  if (server.templateId) {
    const { getMcpTemplate } = await import("./templates/registry");
    await import("@/mcp-templates"); // side-effect: register built-ins
    const template = getMcpTemplate(server.templateId);
    if (!template) return [];
    try {
      const defs = template.materialize(server.parameterValues ?? {});
      // Use the same naming function the runtime registers with, so a kind whose
      // default wire name differs from its kind (e.g. grounding → get_chat_grounding)
      // shows the real tool name — and tool-name validation stays consistent.
      return defs.map((d) => toolNameForTemplateTool(d));
    } catch {
      // Template params may be invalid (operator hasn't finished setup);
      // surface 0 tools rather than crashing the list view.
      return [];
    }
  }
  return [];
}

/**
 * Display-only sibling of {@link listToolNamesForMcpServer} that returns the
 * tool *kinds* a server materializes, for callers that classify a server by
 * what its tools are (e.g. "does it carry session-scoped file tools") rather
 * than what they're named.
 */
export async function listToolKindsForMcpServer(server: {
  id: string;
  templateId: string | null;
  parameterValues: Record<string, unknown> | null;
}): Promise<string[]> {
  if (server.templateId) {
    const { getMcpTemplate } = await import("./templates/registry");
    await import("@/mcp-templates"); // side-effect: register built-ins
    const template = getMcpTemplate(server.templateId);
    if (!template) return [];
    try {
      return template.materialize(server.parameterValues ?? {}).map((d) => d.kind);
    } catch {
      // Template params may be invalid (operator hasn't finished setup);
      // surface 0 tools rather than crashing the list view.
      return [];
    }
  }
  return [];
}

export type McpServerExposingCollection = McpServerPublic & {
  mcpEndpoint: string;
  tools: Array<{
    id: string;
    toolKind: string;
    toolName: string;
    description: string;
    config: Record<string, unknown>;
  }>;
};

/**
 * Find every MCP server that exposes the given Collection — servers store
 * collection refs as slugs in their template `parameterValues`.
 */
export async function listMcpServersForCollection(
  collectionSlug: string,
): Promise<McpServerExposingCollection[]> {
  const byServer = new Map<string, McpServerExposingCollection>();

  // Servers store collection refs as slugs in parameterValues (e.g.
  // { collections: ["slug"] }). Match any JSONB value that contains the slug —
  // covers both collection_list (array) and collection_single (scalar)
  // parameter types. NOTE: this matches any string parameter equal to the
  // slug, a pre-existing (accepted) false-positive surface.
  const templateRows = await db
    .select()
    .from(mcpServer)
    .where(
      sql`EXISTS (
        SELECT 1 FROM jsonb_each(${mcpServer.parameterValues}) kv
        WHERE kv.value @> to_jsonb(${collectionSlug}::text)
      )`,
    )
    .orderBy(mcpServer.createdAt);

  if (templateRows.length > 0) {
    const { getMcpTemplate } = await import("./templates/registry");
    await import("@/mcp-templates");

    for (const r of templateRows) {
      if (byServer.has(r.id)) continue;

      const template = r.templateId ? getMcpTemplate(r.templateId) : null;
      const tools: McpServerExposingCollection["tools"] = [];
      if (template) {
        try {
          const defs = template.materialize(r.parameterValues ?? {});
          for (const d of defs) {
            const toolName = toolNameForTemplateTool(d);
            const policy = resolveToolDescriptionOverridePolicy(d);
            tools.push({
              id: `${r.id}:${toolName}`,
              toolKind: d.kind,
              toolName,
              description:
                (policy.enabled ? descriptionOverrideFor(r.toolOverrides, toolName) : undefined) ??
                d.description ??
                "",
              config: {},
            });
          }
        } catch {
          // parameterValues may be incomplete; show the server with no tools
        }
      }

      byServer.set(r.id, {
        ...r,
        mcpEndpoint: mcpEndpointFor(r.slug),
        tools,
      });
    }
  }

  return [...byServer.values()];
}

/**
 * Top-level string values in `parameterValues` (scalars + array elements) —
 * the collection-slug candidates a server's parameters may reference. NOTE:
 * any string parameter equal to a collection slug matches; a pre-existing
 * (accepted) false-positive surface shared by every exposure resolver.
 */
export function collectionSlugCandidates(parameterValues: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const value of Object.values(parameterValues)) {
    if (typeof value === "string") out.push(value);
    else if (Array.isArray(value)) for (const el of value) if (typeof el === "string") out.push(el);
  }
  return out;
}

/**
 * Batched collection↔server exposure edges: the distinct set of MCP server ids
 * exposing each collection, mirroring the two exposure paths of
 * `listMcpServersForCollection`. Two queries total regardless of collection
 * count — the building block both `countMcpServersForCollections` and
 * `mapCollectionRefsByServer` derive from, replacing per-collection N+1 loops.
 */
export async function exposingServerIdsByCollection(
  collections: Array<{ id: string; slug: string }>,
): Promise<Map<string, Set<string>>> {
  const exposers = new Map<string, Set<string>>();
  for (const c of collections) exposers.set(c.id, new Set());
  if (collections.length === 0) return exposers;

  const slugToId = new Map(collections.map((c) => [c.slug, c.id] as const));
  const add = (collectionId: string, serverId: string) => exposers.get(collectionId)?.add(serverId);

  // Servers reference collections as slugs in parameterValues.
  const templateRows = await db
    .select({ id: mcpServer.id, parameterValues: mcpServer.parameterValues })
    .from(mcpServer);
  for (const r of templateRows) {
    for (const slug of collectionSlugCandidates(r.parameterValues ?? {})) {
      const cid = slugToId.get(slug);
      if (cid) add(cid, r.id);
    }
  }

  return exposers;
}

/**
 * Count, per Collection, how many MCP servers expose it — the batched
 * equivalent of `listMcpServersForCollection(...).length` across many
 * collections. Replaces the per-collection N+1 in the collections list.
 */
export async function countMcpServersForCollections(
  collections: Array<{ id: string; slug: string }>,
): Promise<Map<string, number>> {
  const exposers = await exposingServerIdsByCollection(collections);
  return new Map([...exposers].map(([cid, set]) => [cid, set.size]));
}

/**
 * Inverse of the above: for each MCP server, the collections it exposes
 * (slug + name). Replaces the per-collection N+1 on the MCP servers list,
 * where each card shows which collections its server is wired to.
 */
export async function mapCollectionRefsByServer(
  collections: Array<{ id: string; slug: string; name: string }>,
): Promise<Map<string, Array<{ slug: string; name: string }>>> {
  const exposers = await exposingServerIdsByCollection(collections);
  const byId = new Map(collections.map((c) => [c.id, c] as const));
  const refsByServer = new Map<string, Array<{ slug: string; name: string }>>();
  for (const [collectionId, serverIds] of exposers) {
    const c = byId.get(collectionId);
    if (!c) continue;
    for (const serverId of serverIds) {
      const refs = refsByServer.get(serverId) ?? [];
      refs.push({ slug: c.slug, name: c.name });
      refsByServer.set(serverId, refs);
    }
  }
  return refsByServer;
}

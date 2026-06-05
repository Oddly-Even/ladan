/**
 * Service layer for `mcp_server` + `mcp_server_tool`. An MCP server is an
 * independently-addressable endpoint at `/mcp/{slug}` with its own auth
 * mode (`api_key` or `oauth`) and tool list. Tool lists are dynamic: each
 * `mcp_server_tool` row binds a `toolKind` (the implementation) to a
 * wire-format `toolName` (what the MCP client sees in `tools/list`) and a
 * `config` JSON blob whose shape is validated per kind.
 *
 * api_key-mode servers are authorized by `api_key` rows minted from the
 * `/api-keys` UI — see `src/lib/auth/api-keys.ts`. oauth-mode servers are
 * authorized by JWTs validated against `OAUTH_ISSUER` — see
 * `src/lib/auth/oauth/`.
 */
import { and, eq, inArray, isNotNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, mcpServer, mcpServerTool } from "@/lib/db/schema";
import {
  apiKeyHasAccessToMcp,
  resolveApiKey,
  resolveApiKeyCeiling,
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
import type { Executor } from "@/lib/mcp/provisioning";
import { logger } from "@/lib/logger";
import { verifyJwt } from "@/lib/auth/oauth/verify";
import { resolveEffectiveScopes } from "@/lib/auth/oauth/resolve-scopes";
import {
  OAuthVerificationError,
  type CallerIdentity,
  type DeploymentOAuthConfig,
  type OAuthVerificationErrorCode,
} from "@/lib/auth/oauth/types";
import "@/mcp-templates";

export type McpServerRow = typeof mcpServer.$inferSelect;
export type McpServerToolRow = typeof mcpServerTool.$inferSelect;

export type McpServerPublic = McpServerRow & {
  mcpEndpoint: string;
};

export type McpServerAuthInput =
  | { mode: "api_key" }
  | { mode: "oauth"; requiredScopes?: string[] | null }
  | { mode: "none" };

export type CreateMcpServerInput = {
  slug: string;
  name: string;
  auth?: McpServerAuthInput;
};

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
  authMode: "api_key" | "oauth" | "none";
  requiredScopes: string[] | null;
};

function buildAuthColumns(auth: McpServerAuthInput | undefined): AuthColumns {
  const mode = auth?.mode ?? "api_key";
  if (mode === "api_key") {
    return { authMode: "api_key", requiredScopes: null };
  }
  if (mode === "none") {
    return { authMode: "none", requiredScopes: null };
  }
  return {
    authMode: "oauth",
    requiredScopes: auth && auth.mode === "oauth" ? (auth.requiredScopes ?? null) : null,
  };
}

export async function createMcpServer(input: CreateMcpServerInput): Promise<McpServerPublic> {
  const columns = buildAuthColumns(input.auth);
  const [row] = await db
    .insert(mcpServer)
    .values({
      slug: input.slug,
      name: input.name,
      ...columns,
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return publicShape(row);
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

// ---------------------------------------------------------------------------
// Unified ("composite") servers — bundle existing servers' tools under one slug
// ---------------------------------------------------------------------------

export type UnifiedMember = { serverId: string; prefix: string };
export type UnifiedDiscoveryConfig = {
  enabled: boolean;
  pinned: string[];
  mode?: "discovery" | "code";
};

export type CreateUnifiedMcpServerInput = {
  slug: string;
  name: string;
  members: UnifiedMember[];
  discoveryConfig?: UnifiedDiscoveryConfig | null;
  auth?: McpServerAuthInput;
};

const MEMBER_PREFIX_RE = /^[a-z0-9_]{1,32}$/;
// MCP wire tool-name charset/length (see modelcontextprotocol spec).
const MCP_TOOL_NAME_RE = /^[A-Za-z0-9_-]{1,128}$/;

/**
 * Validate a unified server's member list and return the set of final
 * (prefixed) wire tool names it would expose. Enforces: ≥1 member; valid +
 * unique prefixes; every member exists and is itself non-unified (no nesting);
 * and that no two members produce the same final tool name or one that breaks
 * the MCP name charset/length. Throws with an operator-readable message.
 */
async function validateUnifiedMembers(members: UnifiedMember[]): Promise<Set<string>> {
  if (members.length === 0) throw new Error("a unified MCP server needs at least one member");
  const prefixes = new Set<string>();
  for (const m of members) {
    if (!MEMBER_PREFIX_RE.test(m.prefix)) {
      throw new Error(`invalid member prefix "${m.prefix}" (allowed: a-z, 0-9, _, max 32 chars)`);
    }
    if (prefixes.has(m.prefix)) throw new Error(`duplicate member prefix "${m.prefix}"`);
    prefixes.add(m.prefix);
  }
  const ids = members.map((m) => m.serverId);
  const rows = await db
    .select({
      id: mcpServer.id,
      slug: mcpServer.slug,
      templateId: mcpServer.templateId,
      parameterValues: mcpServer.parameterValues,
      members: mcpServer.members,
    })
    .from(mcpServer)
    .where(inArray(mcpServer.id, ids));
  const byId = new Map(rows.map((r) => [r.id, r]));

  const finalNames = new Set<string>();
  for (const m of members) {
    const row = byId.get(m.serverId);
    if (!row) throw new Error(`member mcp_server ${m.serverId} not found`);
    if (row.members) {
      throw new Error(
        `member mcp_server ${row.slug} is itself a unified server (nesting is unsupported)`,
      );
    }
    const names = await listToolNamesForMcpServer({
      id: row.id,
      templateId: row.templateId,
      parameterValues: row.parameterValues,
    });
    for (const base of names) {
      const final = `${m.prefix}__${base}`;
      if (!MCP_TOOL_NAME_RE.test(final)) {
        throw new Error(`composed tool name "${final}" is not a valid MCP tool name`);
      }
      if (finalNames.has(final)) {
        throw new Error(`duplicate composed tool name "${final}" across members`);
      }
      finalNames.add(final);
    }
  }
  return finalNames;
}

function validateDiscoveryConfig(
  finalNames: Set<string>,
  discoveryConfig: UnifiedDiscoveryConfig | null | undefined,
): void {
  if (!discoveryConfig) return;
  for (const name of discoveryConfig.pinned) {
    if (!finalNames.has(name)) {
      throw new Error(`pinned tool "${name}" is not exposed by any member`);
    }
  }
}

export async function createUnifiedMcpServer(
  input: CreateUnifiedMcpServerInput,
): Promise<McpServerPublic> {
  const finalNames = await validateUnifiedMembers(input.members);
  validateDiscoveryConfig(finalNames, input.discoveryConfig);
  const columns = buildAuthColumns(input.auth);
  const [row] = await db
    .insert(mcpServer)
    .values({
      slug: input.slug,
      name: input.name,
      ...columns,
      members: input.members,
      discoveryConfig: input.discoveryConfig ?? null,
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return publicShape(row);
}

/**
 * Replace a unified server's members (and optionally its discovery config).
 * Refuses to run against a non-unified row so this can't silently convert a
 * template-backed server into a composite one.
 */
export async function updateUnifiedMembers(
  slug: string,
  members: UnifiedMember[],
  discoveryConfig?: UnifiedDiscoveryConfig | null,
): Promise<McpServerPublic | null> {
  const [existing] = await db
    .select({ id: mcpServer.id, members: mcpServer.members })
    .from(mcpServer)
    .where(eq(mcpServer.slug, slug))
    .limit(1);
  if (!existing) return null;
  if (!existing.members) {
    throw new Error(`mcp_server ${slug} is not a unified server`);
  }
  const finalNames = await validateUnifiedMembers(members);
  validateDiscoveryConfig(finalNames, discoveryConfig);
  const patch: Partial<typeof mcpServer.$inferInsert> = { members };
  if (discoveryConfig !== undefined) patch.discoveryConfig = discoveryConfig;
  const [updated] = await db
    .update(mcpServer)
    .set(patch)
    .where(eq(mcpServer.slug, slug))
    .returning();
  return updated ? publicShape(updated) : null;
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
 * preserving the row id — so api-key scopes and gateway memberships keyed by that
 * id stay attached (a delete + recreate would orphan them). Caller validates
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
    // An explicit auth block sets the mode (and oauth scopes) outright.
    const cols = buildAuthColumns(input.auth);
    patch.authMode = cols.authMode;
    patch.requiredScopes = cols.requiredScopes;
  } else if (input.requiredScopes !== undefined) {
    // Only honour scope edits on oauth-mode rows. Skip silently otherwise —
    // scopes on an api_key-mode server would be misleading (api_keys
    // authorize at the key level, not via JWT scope claims).
    const existing = await db
      .select({ authMode: mcpServer.authMode })
      .from(mcpServer)
      .where(eq(mcpServer.slug, slug))
      .limit(1);
    if (existing[0]?.authMode === "oauth") {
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

/**
 * Prune references to now-deleted servers from every gateway's `members` JSONB
 * (and any discovery pins under a removed member's prefix). The `members` column
 * has no FK (see schema), so without this a deleted member lingers as a broken
 * "member no longer exists" card and blocks editing the gateway (its
 * validateUnifiedMembers throws on the missing id). Runs inside the caller's
 * transaction so deletion + prune are atomic — call it after deleting servers.
 */
export async function pruneGatewayMemberRefs(tx: Executor, deletedIds: Set<string>): Promise<void> {
  if (deletedIds.size === 0) return;
  const gateways = await tx
    .select({
      id: mcpServer.id,
      members: mcpServer.members,
      discoveryConfig: mcpServer.discoveryConfig,
    })
    .from(mcpServer)
    .where(isNotNull(mcpServer.members));
  for (const gw of gateways) {
    const members = gw.members ?? [];
    const removed = members.filter((m) => deletedIds.has(m.serverId));
    if (removed.length === 0) continue;
    const nextMembers = members.filter((m) => !deletedIds.has(m.serverId));
    // Pinned names are `${prefix}__${tool}` — drop any under a removed prefix.
    let nextDiscovery = gw.discoveryConfig;
    const pinned = nextDiscovery?.pinned;
    if (pinned && pinned.length > 0) {
      const removedPrefixes = removed.map((m) => `${m.prefix}__`);
      const prunedPinned = pinned.filter(
        (name) => !removedPrefixes.some((p) => name.startsWith(p)),
      );
      if (prunedPinned.length !== pinned.length) {
        nextDiscovery = { ...nextDiscovery!, pinned: prunedPinned };
      }
    }
    await tx
      .update(mcpServer)
      .set({ members: nextMembers, discoveryConfig: nextDiscovery })
      .where(eq(mcpServer.id, gw.id));
  }
}

/**
 * Gateways (unified servers) that list `serverId` as a member. Used to warn at
 * delete time that removing this server will shrink those gateways' surfaces
 * (the prune is silent otherwise — see {@link pruneGatewayMemberRefs}).
 */
export async function listGatewaysReferencingMember(
  serverId: string,
): Promise<Array<{ slug: string; name: string }>> {
  const gateways = await db
    .select({ slug: mcpServer.slug, name: mcpServer.name, members: mcpServer.members })
    .from(mcpServer)
    .where(isNotNull(mcpServer.members));
  return gateways
    .filter((g) => (g.members ?? []).some((m) => m.serverId === serverId))
    .map((g) => ({ slug: g.slug, name: g.name }));
}

export async function deleteMcpServerBySlug(slug: string): Promise<string | null> {
  return db.transaction(async (tx) => {
    const deleted = await tx
      .delete(mcpServer)
      .where(eq(mcpServer.slug, slug))
      .returning({ id: mcpServer.id });
    const id = deleted[0]?.id ?? null;
    if (!id) return null;
    await pruneGatewayMemberRefs(tx, new Set([id]));
    return id;
  });
}

/**
 * Per-request auth resolution for the `/mcp/{slug}` route handler.
 * Dispatches by the row's `auth_mode`:
 *   - `api_key`: looks up the bearer in `api_key` (prefix-indexed, argon2-
 *     verified), checks `apiKeyHasAccessToMcp(apiKeyId, row.id)`. On
 *     success returns `{ id, identity: null, apiKeyId }`.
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
  authMode: "api_key" | "oauth" | "none";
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

export async function resolveMcpServerForRequest(
  slug: string,
  request: Request,
): Promise<ResolveMcpServerResult> {
  const [row] = await db
    .select({
      id: mcpServer.id,
      slug: mcpServer.slug,
      authMode: mcpServer.authMode,
      requiredScopes: mcpServer.requiredScopes,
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
      audience: row.authMode === "oauth" ? audienceFor(row.slug) : null,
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
    const hasAccess = await apiKeyHasAccessToMcp(resolved.apiKeyId, row.id);
    if (!hasAccess) {
      return {
        ok: false,
        code: "invalid_token",
        message: "api key is not scoped to this mcp server",
        audience: null,
        slug: row.slug,
      };
    }
    const keyCeiling = await resolveApiKeyCeiling(resolved.apiKeyId);
    return {
      ok: true,
      id: row.id,
      slug: row.slug,
      authMode: "api_key",
      identity: null,
      apiKeyId: resolved.apiKeyId,
      keyCeiling,
      audience: null,
      effectiveScopes: [],
    };
  }

  // oauth mode
  const config = loadConfig();
  if (!config.OAUTH_ISSUER) {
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
    issuer: config.OAUTH_ISSUER,
    jwksUri: config.OAUTH_JWKS_URI ?? null,
    audienceOverride: config.OAUTH_AUDIENCE ?? null,
    defaultScopes: config.OAUTH_DEFAULT_SCOPES,
    clockToleranceSeconds: config.OAUTH_CLOCK_TOLERANCE_SECONDS,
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
    return {
      ok: true,
      id: row.id,
      slug: row.slug,
      authMode: "oauth",
      identity,
      apiKeyId: null,
      keyCeiling: null,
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
 * Caller credential context for unified-server member-access checks. Built by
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
 * Whether a unified-server caller may see a given member server's tools. The
 * rule is "no escalation": a member's tools are included only if the caller's
 * own credential would independently pass that member's auth check.
 *   - member `none`    → always accessible.
 *   - member `api_key` → caller presented an api key scoped to the member.
 *   - member `oauth`   → caller's JWT identity carries the member's effective
 *                        required scopes (NULL inherits OAUTH_DEFAULT_SCOPES).
 */
export async function callerCanAccessMember(
  access: McpCallerAccess,
  member: { id: string; authMode: "api_key" | "oauth" | "none"; requiredScopes: string[] | null },
): Promise<boolean> {
  if (member.authMode === "none") return true;
  if (member.authMode === "api_key") {
    return access.apiKeyId !== null && (await apiKeyHasAccessToMcp(access.apiKeyId, member.id));
  }
  // oauth
  if (!access.identity) return false;
  const required = resolveEffectiveScopes(member.requiredScopes, loadConfig().OAUTH_DEFAULT_SCOPES);
  const have = new Set(access.identity.scopes);
  return required.every((s) => have.has(s));
}

/**
 * List every oauth-mode server's slug + effective scopes. Used by the PRM
 * endpoints; isolated here so the resolution rule stays in one place.
 */
export async function listOAuthMcpServers(): Promise<
  Array<{ slug: string; effectiveScopes: string[]; audience: string }>
> {
  const config = loadConfig();
  const defaultScopes = config.OAUTH_DEFAULT_SCOPES;
  const audienceOverride = config.OAUTH_AUDIENCE ?? null;
  const rows = await db
    .select({
      slug: mcpServer.slug,
      requiredScopes: mcpServer.requiredScopes,
    })
    .from(mcpServer)
    .where(eq(mcpServer.authMode, "oauth"));
  return rows.map((r) => ({
    slug: r.slug,
    effectiveScopes: resolveEffectiveScopes(r.requiredScopes, defaultScopes),
    audience: audienceOverride ?? audienceFor(r.slug),
  }));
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

// ---------------------------------------------------------------------------
// Tools attached to an MCP server
// ---------------------------------------------------------------------------

export type AddMcpServerToolInput = {
  mcpServerId: string;
  toolKind: string;
  toolName: string;
  /** Empty string ⇒ fall back to the kind's default at register-time. */
  description?: string;
  config: Record<string, unknown>;
};

export async function addToolToMcpServer(input: AddMcpServerToolInput): Promise<McpServerToolRow> {
  // Both kinds pin a set of collections that must share one embedding model.
  if (input.toolKind === "search_knowledge" || input.toolKind === "deep_retrieve") {
    await assertSearchKnowledgeConfig(input.config);
  }
  const [row] = await db
    .insert(mcpServerTool)
    .values({
      mcpServerId: input.mcpServerId,
      toolKind: input.toolKind,
      toolName: input.toolName,
      description: input.description ?? "",
      config: input.config,
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return row;
}

/**
 * Defense-in-depth check at the service layer: the schema validates shape
 * (`{ collectionIds: uuid[] }`) but the same-embedding-model invariant
 * spans rows so it needs a DB round-trip. Both sides matter: the schema
 * keeps malformed JSON out, this keeps semantically-impossible
 * combinations out.
 */
async function assertSearchKnowledgeConfig(config: Record<string, unknown>): Promise<void> {
  const raw = config.collectionIds;
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("search_knowledge config requires `collectionIds` (non-empty array of UUIDs)");
  }
  for (const v of raw) {
    if (typeof v !== "string") {
      throw new Error("search_knowledge `collectionIds` must contain UUID strings");
    }
  }
  await assertCollectionsShareEmbeddingModel(raw as string[]);
}

export type UpdateMcpServerToolInput = {
  description?: string;
  config?: Record<string, unknown>;
};

export async function updateMcpServerTool(
  id: string,
  input: UpdateMcpServerToolInput,
): Promise<McpServerToolRow | null> {
  const patch: Partial<typeof mcpServerTool.$inferInsert> = {};
  if (input.description !== undefined) patch.description = input.description;
  if (input.config !== undefined) patch.config = input.config;
  if (Object.keys(patch).length === 0) {
    const [row] = await db.select().from(mcpServerTool).where(eq(mcpServerTool.id, id)).limit(1);
    return row ?? null;
  }

  if (input.config !== undefined) {
    // Re-validate the search_knowledge invariant on every config edit. We
    // need the row's `toolKind` to know whether to apply this check.
    const [existing] = await db
      .select({ toolKind: mcpServerTool.toolKind })
      .from(mcpServerTool)
      .where(eq(mcpServerTool.id, id))
      .limit(1);
    if (!existing) return null;
    if (existing.toolKind === "search_knowledge" || existing.toolKind === "deep_retrieve") {
      await assertSearchKnowledgeConfig(input.config);
    }
  }

  const [updated] = await db
    .update(mcpServerTool)
    .set(patch)
    .where(eq(mcpServerTool.id, id))
    .returning();
  return updated ?? null;
}

export async function listToolsForMcpServer(mcpServerId: string): Promise<McpServerToolRow[]> {
  return db.select().from(mcpServerTool).where(eq(mcpServerTool.mcpServerId, mcpServerId));
}

/**
 * Display-only summary of the tool surface exposed by a server. Resolves
 * tool names from EITHER the template's materialize output (for
 * template-backed servers — no `mcp_server_tool` rows exist for those) OR
 * the legacy `mcp_server_tool` rows. Use this for list-view summaries; for
 * actual tool registration on an `McpServer` instance, use
 * `getToolsForMcpServer` from `tool-registry.ts`.
 */
export async function listToolNamesForMcpServer(server: {
  id: string;
  templateId: string | null;
  parameterValues: Record<string, unknown> | null;
  members?: Array<{ serverId: string; prefix: string }> | null;
}): Promise<string[]> {
  // Unified server: concatenate each member's (prefixed) tool names.
  if (server.members) {
    const ids = server.members.map((m) => m.serverId);
    if (ids.length === 0) return [];
    const rows = await db
      .select({
        id: mcpServer.id,
        templateId: mcpServer.templateId,
        parameterValues: mcpServer.parameterValues,
        members: mcpServer.members,
      })
      .from(mcpServer)
      .where(inArray(mcpServer.id, ids));
    const byId = new Map(rows.map((r) => [r.id, r]));
    const out: string[] = [];
    for (const m of server.members) {
      const row = byId.get(m.serverId);
      if (!row || row.members) continue; // skip dangling / nested members
      const names = await listToolNamesForMcpServer({
        id: row.id,
        templateId: row.templateId,
        parameterValues: row.parameterValues,
      });
      for (const base of names) out.push(`${m.prefix}__${base}`);
    }
    return out;
  }
  if (server.templateId) {
    const { getMcpTemplate } = await import("./templates/registry");
    await import("@/mcp-templates"); // side-effect: register built-ins
    const template = getMcpTemplate(server.templateId);
    if (!template) return [];
    try {
      const defs = template.materialize(server.parameterValues ?? {});
      // Use the same naming function the runtime registers with, so a kind whose
      // default wire name differs from its kind (e.g. grounding → get_chat_grounding)
      // shows the real tool name — and unified prefixing/validation stays consistent.
      return defs.map((d) => toolNameForTemplateTool(d));
    } catch {
      // Template params may be invalid (operator hasn't finished setup);
      // surface 0 tools rather than crashing the list view.
      return [];
    }
  }
  const rows = await listToolsForMcpServer(server.id);
  return rows.map((r) => r.toolName);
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
 * Find every MCP server that exposes the given Collection. Covers both
 * legacy servers (explicit `mcp_server_tool` rows with `collectionIds`)
 * and template-backed servers (collection slugs in `parameterValues`).
 */
export async function listMcpServersForCollection(
  collectionId: string,
  collectionSlug: string,
): Promise<McpServerExposingCollection[]> {
  const byServer = new Map<string, McpServerExposingCollection>();

  // 1. Legacy/freeform servers with explicit mcp_server_tool rows.
  const toolRows = await db
    .select({
      id: mcpServer.id,
      slug: mcpServer.slug,
      name: mcpServer.name,
      description: mcpServer.description,
      authMode: mcpServer.authMode,
      requiredScopes: mcpServer.requiredScopes,
      templateId: mcpServer.templateId,
      parameterValues: mcpServer.parameterValues,
      toolOverrides: mcpServer.toolOverrides,
      members: mcpServer.members,
      discoveryConfig: mcpServer.discoveryConfig,
      externallyManaged: mcpServer.externallyManaged,
      createdAt: mcpServer.createdAt,
      toolId: mcpServerTool.id,
      toolKind: mcpServerTool.toolKind,
      toolName: mcpServerTool.toolName,
      toolDescription: mcpServerTool.description,
      toolConfig: mcpServerTool.config,
    })
    .from(mcpServerTool)
    .innerJoin(mcpServer, eq(mcpServer.id, mcpServerTool.mcpServerId))
    .where(
      sql`${mcpServerTool.config}->'collectionIds' @> ${JSON.stringify([collectionId])}::jsonb`,
    )
    .orderBy(mcpServer.createdAt);

  for (const r of toolRows) {
    let server = byServer.get(r.id);
    if (!server) {
      server = {
        id: r.id,
        slug: r.slug,
        name: r.name,
        description: r.description,
        authMode: r.authMode,
        requiredScopes: r.requiredScopes,
        templateId: r.templateId,
        parameterValues: r.parameterValues,
        toolOverrides: r.toolOverrides,
        members: r.members,
        discoveryConfig: r.discoveryConfig,
        externallyManaged: r.externallyManaged,
        createdAt: r.createdAt,
        mcpEndpoint: mcpEndpointFor(r.slug),
        tools: [],
      };
      byServer.set(r.id, server);
    }
    server.tools.push({
      id: r.toolId,
      toolKind: r.toolKind,
      toolName: r.toolName,
      description: r.toolDescription,
      config: r.toolConfig,
    });
  }

  // 2. Template-backed servers store collection refs as slugs in
  //    parameterValues (e.g. { collections: ["slug"] }). Match any JSONB
  //    value that contains the slug — covers both collection_list (array)
  //    and collection_single (scalar) parameter types.
  const templateRows = await db
    .select()
    .from(mcpServer)
    .where(
      and(
        isNotNull(mcpServer.templateId),
        sql`EXISTS (
          SELECT 1 FROM jsonb_each(${mcpServer.parameterValues}) kv
          WHERE kv.value @> to_jsonb(${collectionSlug}::text)
        )`,
      ),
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

export async function deleteMcpServerTool(id: string): Promise<boolean> {
  const deleted = await db
    .delete(mcpServerTool)
    .where(eq(mcpServerTool.id, id))
    .returning({ id: mcpServerTool.id });
  return deleted.length > 0;
}

/**
 * Validate the multi-collection invariant for `search_knowledge` tools: all
 * `collectionIds` must reference existing Collections that share a single
 * `embedding_model_id`. Returns the shared `embeddingModelId` on success
 * for callers that want to surface it; throws with a clear message on
 * mismatch or missing rows.
 */
export async function assertCollectionsShareEmbeddingModel(
  collectionIds: string[],
): Promise<{ embeddingModelId: string }> {
  if (collectionIds.length === 0) {
    throw new Error("at least one collectionId is required");
  }
  const rows = await db
    .select({ id: collection.id, embeddingModelId: collection.embeddingModelId })
    .from(collection)
    .where(inArray(collection.id, collectionIds));
  if (rows.length !== collectionIds.length) {
    const found = new Set(rows.map((r) => r.id));
    const missing = collectionIds.filter((id) => !found.has(id));
    throw new Error(`collection(s) not found: ${missing.join(", ")}`);
  }
  const first = rows[0]!.embeddingModelId;
  for (const r of rows) {
    if (r.embeddingModelId !== first) {
      throw new Error(
        "all collections in one search_knowledge tool must share the same embedding model",
      );
    }
  }
  return { embeddingModelId: first };
}

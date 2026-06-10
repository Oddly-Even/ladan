/**
 * Service layer for `api_key` + `api_key_mcp_server`. An API key is a
 * first-class bearer credential operators mint from `/api-keys`. Each key
 * is either **global** (`scopeKind='all'` — accepted by any `api_key`-mode
 * *data* MCP server; system endpoints like `management` always require an
 * explicit `api_key_mcp_server` row) or **restricted** (`scopeKind='restricted'`
 * — accepted only by the MCP servers listed in `api_key_mcp_server`).
 *
 * Lookup is two-stage: `tokenLookupPrefix` (first 12 chars of cleartext)
 * is an indexed equality probe, then the surviving row's argon2 hash is
 * verified. A candidate that matches no prefix is rejected without any
 * argon2 work, which keeps failed-bearer floods cheap.
 *
 * `lastUsedAt` is touched fire-and-forget on every successful resolve,
 * debounced to ≥60s via a `WHERE last_used_at IS NULL OR last_used_at < now() - interval '1 minute'`
 * predicate so we don't write per-request on hot keys.
 */
import {
  and,
  count,
  desc,
  eq,
  exists,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  apiKey,
  apiKeyCollection,
  apiKeyDataSource,
  apiKeyMcpServer,
  apiKeyUserBinding,
  collection,
  mcpServer,
  resourceTag,
} from "@/lib/db/schema";
import { SYSTEM_TEMPLATE_IDS } from "@/lib/mcp/system-endpoints";
import { mintBearer, verifyBearer } from "@/lib/auth/bearer";
import {
  bearerCacheKey,
  getCachedBearer,
  getCachedGrant,
  invalidateApiKey,
  putCachedBearer,
  putCachedGrant,
} from "@/lib/auth/api-key-auth-cache";
import {
  addResourceTags,
  groupTagsByResourceId,
  listResourceIdsByTagKeys,
  listResourceTags,
} from "@/lib/resource-tags";
import type { Capability } from "@/lib/mcp/tools/capabilities";
import type { HeaderProfile } from "@/lib/auth/identity/header-profiles";
import { OPEN_USER_POLICY, type UserPolicy } from "@/lib/auth/identity/policy";
import { resolveBoundTagKeys, type ApiKeyUserBinding } from "@/lib/auth/identity/bindings";
import type { CallerIdentity, IdentityAssurance } from "@/lib/auth/oauth/types";

export type ApiKeyRow = typeof apiKey.$inferSelect;

/**
 * The end-user policy fields an operator sets on a grant. Every field is
 * optional on input (omit ⇒ leave at default / untouched); the persisted shape
 * is the full {@link UserPolicy} (see `src/lib/auth/identity/policy.ts`).
 */
export type UserPolicyInput = {
  trustForwardedUser?: boolean;
  forwardedHeaderProfile?: HeaderProfile | null;
  requireUser?: boolean;
  minAssurance?: IdentityAssurance;
  userAllowEmails?: string[] | null;
  userAllowDomains?: string[] | null;
  userDenyEmails?: string[] | null;
  allowedTenants?: string[] | null;
  ipAllowCidrs?: string[] | null;
  /** What an unmapped end-user gets when ABAC bindings exist. */
  unmappedUserAccess?: "none" | "ceiling";
};

/** Columns of `api_key` carrying the end-user policy — the persisted projection. */
type UserPolicyColumns = Pick<
  ApiKeyRow,
  | "trustForwardedUser"
  | "forwardedHeaderProfile"
  | "requireUser"
  | "minAssurance"
  | "userAllowEmails"
  | "userAllowDomains"
  | "userDenyEmails"
  | "allowedTenants"
  | "ipAllowCidrs"
>;

/** Map persisted columns → the runtime {@link UserPolicy} the resolver evaluates. */
export function userPolicyFromColumns(row: UserPolicyColumns): UserPolicy {
  return {
    trustForwardedUser: row.trustForwardedUser,
    forwardedHeaderProfile: row.forwardedHeaderProfile,
    requireUser: row.requireUser,
    minAssurance: row.minAssurance,
    allowEmails: row.userAllowEmails,
    allowDomains: row.userAllowDomains,
    denyEmails: row.userDenyEmails,
    allowedTenants: row.allowedTenants,
    ipAllowCidrs: row.ipAllowCidrs,
  };
}

/**
 * Build the insert/update patch for the policy columns from a partial input.
 * Only keys present in `input` are written, so callers leave unspecified fields
 * untouched (update) or at their column default (insert). `forwardedHeaderProfile`
 * is forced to NULL whenever `trustForwardedUser` is explicitly turned off, so we
 * never violate the `api_key_forwarded_profile_requires_trust` check constraint.
 */
function userPolicyPatch(input: UserPolicyInput): Partial<typeof apiKey.$inferInsert> {
  const patch: Partial<typeof apiKey.$inferInsert> = {};
  if (input.unmappedUserAccess !== undefined) patch.unmappedUserAccess = input.unmappedUserAccess;
  if (input.trustForwardedUser !== undefined) patch.trustForwardedUser = input.trustForwardedUser;
  if (input.forwardedHeaderProfile !== undefined)
    patch.forwardedHeaderProfile = input.forwardedHeaderProfile;
  if (input.requireUser !== undefined) patch.requireUser = input.requireUser;
  if (input.minAssurance !== undefined) patch.minAssurance = input.minAssurance;
  if (input.userAllowEmails !== undefined) patch.userAllowEmails = input.userAllowEmails;
  if (input.userAllowDomains !== undefined) patch.userAllowDomains = input.userAllowDomains;
  if (input.userDenyEmails !== undefined) patch.userDenyEmails = input.userDenyEmails;
  if (input.allowedTenants !== undefined) patch.allowedTenants = input.allowedTenants;
  if (input.ipAllowCidrs !== undefined) patch.ipAllowCidrs = input.ipAllowCidrs;
  if (patch.trustForwardedUser === false) patch.forwardedHeaderProfile = null;
  return patch;
}

export type ApiKeyPublic = Omit<ApiKeyRow, "tokenHash" | "tokenLookupPrefix" | "capabilityScope">;

/** A freeform user/system tag on a grant (mirrors `resource_tag`). */
export type ApiKeyTag = { key: string; label: string; kind: "system" | "user" };

export type ApiKeyWithScope = ApiKeyPublic & {
  scopeKind: "all" | "restricted";
  mcpServerIds: string[];
  /**
   * Collection ceiling. `[]` ⇒ unrestricted (no `api_key_collection` rows);
   * a non-empty array ⇒ the key's retrieval is clamped to exactly these ids.
   */
  collectionIds: string[];
  /** Capability ceiling. `null` ⇒ all capabilities; otherwise the granted bundles. */
  capabilities: Capability[] | null;
  /** Freeform tags from `resource_tag` (`resourceType='api_key'`). */
  tags: ApiKeyTag[];
  /** End-user policy (the subject plane). The all-permissive default for legacy grants. */
  userPolicy: UserPolicy;
  /** ABAC role/group → collection-tag bindings. Empty ⇒ ABAC inactive for this grant. */
  bindings: ApiKeyUserBinding[];
};

/**
 * A filter over the grant list, shared by the grouped/flat/paginated queries.
 * Serializable so the page can hand it straight to the lazy-expand server
 * action. Each facet is OR-within / AND-across.
 */
export type ApiKeyListFilter = {
  /** Case-insensitive substring over name + token preview. */
  query?: string;
  /** `origin = ANY(...)` — empty/omitted ⇒ all origins. */
  origins?: string[];
  /** `resource_tag.key = ANY(...)` via EXISTS — empty/omitted ⇒ all tags. */
  tagKeys?: string[];
  /** Revocation status; omitted ⇒ both. */
  status?: "active" | "revoked";
};

type ListPage = { offset: number; limit: number };

/**
 * The request-time enforcement ceiling for a resolved key. `collectionIds: null`
 * and `capabilities: null` both mean "unrestricted on that axis" (legacy keys).
 */
export type ApiKeyCeiling = {
  collectionIds: string[] | null;
  capabilities: Capability[] | null;
  /**
   * Tool-exposure mode for this grant. `flat` (default) lists every resolved
   * tool; `discovery` puts the endpoint behind the `search_tools`/`load_tools`
   * handshake; `code` exposes `search_docs`/`run_code` (the code-mode engine).
   * Threaded into the per-request server build alongside the collection +
   * capability axes. See `src/lib/mcp/discovery.ts`.
   */
  toolExposure: "flat" | "discovery" | "code";
};

export type ApiKeyWithCleartext = ApiKeyPublic & {
  cleartext: string;
};

const TOKEN_LOOKUP_PREFIX_LEN = 12;
const LAST_USED_DEBOUNCE = sql`interval '1 minute'`;

function publicShape(row: ApiKeyRow): ApiKeyPublic {
  const { tokenHash: _h, tokenLookupPrefix: _p, capabilityScope: _c, ...rest } = row;
  return rest;
}

function prefixOf(cleartext: string): string {
  return cleartext.slice(0, TOKEN_LOOKUP_PREFIX_LEN);
}

export type CreateApiKeyInput = {
  name: string;
  scopeKind: "all" | "restricted";
  /** Required when `scopeKind === 'restricted'`; ignored when `'all'`. */
  mcpServerIds?: string[];
  /**
   * Collection ceiling. Omit / empty ⇒ unrestricted. When non-empty, the key's
   * retrieval tools are clamped to exactly these collection ids at request time.
   */
  collectionIds?: string[];
  /** Capability ceiling. Omit ⇒ all capabilities; otherwise the granted bundles. */
  capabilities?: Capability[];
  /** Tool-exposure mode. Defaults to `flat` when omitted. */
  toolExposure?: "flat" | "discovery" | "code";
  /** Defaults to `true` when omitted. */
  apiAccess?: boolean;
  /**
   * Provisioning authority — grants the collection-provisioning REST routes
   * (`POST /api/collections`, `GET /api/collections/{slug}/mcp`) and nothing
   * else. Defaults to `false`. A provisioning-only key is minted as
   * `scopeKind:'restricted'` with no `mcpServerIds` and `apiAccess:false`.
   */
  provisioning?: boolean;
  /** Who minted this grant (the navigation origin). Defaults to `"manual"`. */
  origin?: string;
  /** Grouping bucket (parent object). Omit / null ⇒ Ungrouped. */
  groupLabel?: string | null;
  /** Freeform tags to attach on create (`kind='user'`). */
  tags?: { key: string; label: string }[];
  /** End-user policy (subject plane). Omit ⇒ all-permissive (legacy behaviour). */
  userPolicy?: UserPolicyInput;
  /** ABAC role/group → collection-tag bindings. Omit ⇒ none (ABAC inactive). */
  bindings?: ApiKeyUserBinding[];
};

/**
 * Mint a fresh key + cleartext, persist hash/preview/prefix, and link the
 * requested mcp_server scope rows. Cleartext is returned exactly once;
 * callers must show it to the operator immediately and rely on rotation
 * for any future need.
 */
export async function createApiKey(input: CreateApiKeyInput): Promise<ApiKeyWithCleartext> {
  const ids = input.scopeKind === "restricted" ? (input.mcpServerIds ?? []) : [];
  const provisioning = input.provisioning ?? false;
  // A restricted key must carry at least one authority axis. Besides MCP-server
  // access it can grant REST API access (`apiAccess`) or provisioning — so a
  // provisioning-only key (no servers) is valid and reaches no `/mcp/{slug}`.
  if (
    input.scopeKind === "restricted" &&
    ids.length === 0 &&
    input.apiAccess !== true &&
    !provisioning
  ) {
    throw new Error("restricted api keys require at least one mcpServerId");
  }
  const collectionIds = input.collectionIds ?? [];
  const capabilities = input.capabilities ?? null;

  const bearer = await mintBearer();

  const row = await db.transaction(async (tx) => {
    const [inserted] = await tx
      .insert(apiKey)
      .values({
        name: input.name,
        tokenHash: bearer.hash,
        tokenPreview: bearer.preview,
        tokenLookupPrefix: prefixOf(bearer.cleartext),
        scopeKind: input.scopeKind,
        apiAccess: input.apiAccess ?? true,
        toolExposure: input.toolExposure ?? "flat",
        capabilityScope: capabilities,
        provisioning,
        origin: input.origin ?? "manual",
        groupLabel: input.groupLabel ?? null,
        ...(input.userPolicy ? userPolicyPatch(input.userPolicy) : {}),
      })
      .returning();
    if (!inserted) throw new Error("api_key insert returned no row");
    if (ids.length > 0) {
      await tx.insert(apiKeyMcpServer).values(
        ids.map((mcpServerId) => ({
          apiKeyId: inserted.id,
          mcpServerId,
        })),
      );
    }
    if (collectionIds.length > 0) {
      await tx.insert(apiKeyCollection).values(
        collectionIds.map((collectionId) => ({
          apiKeyId: inserted.id,
          collectionId,
        })),
      );
    }
    if (input.tags && input.tags.length > 0) {
      await addResourceTags(
        input.tags.map((t) => ({
          resourceType: "api_key" as const,
          resourceId: inserted.id,
          key: t.key,
          label: t.label,
          kind: "user" as const,
        })),
        tx,
      );
    }
    if (input.bindings && input.bindings.length > 0) {
      await setApiKeyBindings(inserted.id, input.bindings, tx);
    }
    return inserted;
  });

  return { ...publicShape(row), cleartext: bearer.cleartext };
}

/**
 * Hydrate a page of raw `api_key` rows into `ApiKeyWithScope` — the
 * mcp-server + collection ceilings and the freeform tags, fetched for exactly
 * this page's ids (so the payload stays small even at thousands of grants).
 */
async function hydrateScope(rows: ApiKeyRow[]): Promise<ApiKeyWithScope[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const joins = await db
    .select()
    .from(apiKeyMcpServer)
    .where(inArray(apiKeyMcpServer.apiKeyId, ids));
  const collJoins = await db
    .select()
    .from(apiKeyCollection)
    .where(inArray(apiKeyCollection.apiKeyId, ids));
  const bindingRows = await db
    .select()
    .from(apiKeyUserBinding)
    .where(inArray(apiKeyUserBinding.apiKeyId, ids));
  const tagRows = await listResourceTags("api_key", ids);
  const bindingByKey = new Map<string, ApiKeyUserBinding[]>();
  for (const b of bindingRows) {
    const arr = bindingByKey.get(b.apiKeyId) ?? [];
    arr.push({ claimType: b.claimType, claimValue: b.claimValue, tagKey: b.tagKey });
    bindingByKey.set(b.apiKeyId, arr);
  }
  const byKey = new Map<string, string[]>();
  for (const j of joins) {
    const arr = byKey.get(j.apiKeyId) ?? [];
    arr.push(j.mcpServerId);
    byKey.set(j.apiKeyId, arr);
  }
  const collByKey = new Map<string, string[]>();
  for (const j of collJoins) {
    const arr = collByKey.get(j.apiKeyId) ?? [];
    arr.push(j.collectionId);
    collByKey.set(j.apiKeyId, arr);
  }
  const tagByKey = groupTagsByResourceId(tagRows);
  return rows.map((r) => ({
    ...publicShape(r),
    scopeKind: r.scopeKind,
    mcpServerIds: byKey.get(r.id) ?? [],
    collectionIds: collByKey.get(r.id) ?? [],
    capabilities: r.capabilityScope ?? null,
    tags: (tagByKey.get(r.id) ?? []).map((t) => ({ key: t.key, label: t.label, kind: t.kind })),
    userPolicy: userPolicyFromColumns(r),
    bindings: bindingByKey.get(r.id) ?? [],
  }));
}

export async function listApiKeys(): Promise<ApiKeyWithScope[]> {
  // Newest first — non-paginated full read for the MCP `list_api_keys` op and
  // other non-UI callers. The UI uses the server-paginated queries below.
  const rows = await db.select().from(apiKey).orderBy(desc(apiKey.createdAt));
  return hydrateScope(rows);
}

/** Build the AND-across / OR-within WHERE conditions shared by the list queries. */
function buildFilterConditions(filter: ApiKeyListFilter): (SQL | undefined)[] {
  const conds: (SQL | undefined)[] = [];
  const q = filter.query?.trim();
  if (q) conds.push(or(ilike(apiKey.name, `%${q}%`), ilike(apiKey.tokenPreview, `%${q}%`)));
  if (filter.origins && filter.origins.length > 0) {
    conds.push(inArray(apiKey.origin, filter.origins));
  }
  if (filter.status === "active") conds.push(isNull(apiKey.revokedAt));
  if (filter.status === "revoked") conds.push(isNotNull(apiKey.revokedAt));
  if (filter.tagKeys && filter.tagKeys.length > 0) {
    conds.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(resourceTag)
          .where(
            and(
              eq(resourceTag.resourceType, "api_key"),
              eq(resourceTag.resourceId, apiKey.id),
              inArray(resourceTag.key, filter.tagKeys),
            ),
          ),
      ),
    );
  }
  return conds;
}

/**
 * One page of grants for the grouped list view, ordered so a group's members
 * are contiguous (largest group first, newest-first within a group) and each
 * row carries its group key + the group's full size. A window count yields the
 * full partition size even though the page is `limit`-ed, so a group that spans
 * a page boundary still reports its true count. `total` is the grant total
 * (identical to the flat view), so a single bottom paginator drives both views.
 */
export async function listApiKeysGroupedPage(
  by: "group" | "origin",
  filter: ApiKeyListFilter,
  page: ListPage,
): Promise<{
  rows: (ApiKeyWithScope & { groupKey: string | null; groupSize: number })[];
  total: number;
}> {
  const col = by === "group" ? apiKey.groupLabel : apiKey.origin;
  const where = and(...buildFilterConditions(filter));
  const sizeExpr = sql<number>`count(*) over (partition by ${col})`;
  const [totals] = await db.select({ total: count() }).from(apiKey).where(where);
  const slice = await db
    .select({ row: apiKey, groupSize: sizeExpr.as("group_size") })
    .from(apiKey)
    .where(where)
    .orderBy(desc(sizeExpr), col, desc(apiKey.createdAt), apiKey.id)
    .limit(page.limit)
    .offset(page.offset);
  const hydrated = await hydrateScope(slice.map((r) => r.row));
  const rows = slice.map((s, i) => ({
    ...hydrated[i]!,
    groupKey: by === "group" ? s.row.groupLabel : s.row.origin,
    groupSize: Number(s.groupSize),
  }));
  return { rows, total: totals?.total ?? 0 };
}

/** One page of grants matching `filter`, ungrouped (the `groupBy=none` view). */
export async function listApiKeysPage(
  filter: ApiKeyListFilter,
  page: ListPage,
): Promise<{ rows: ApiKeyWithScope[]; total: number }> {
  return queryApiKeyPage(and(...buildFilterConditions(filter)), page);
}

async function queryApiKeyPage(
  where: SQL | undefined,
  page: ListPage,
): Promise<{ rows: ApiKeyWithScope[]; total: number }> {
  const [totals] = await db.select({ total: count() }).from(apiKey).where(where);
  const rows = await db
    .select()
    .from(apiKey)
    .where(where)
    .orderBy(desc(apiKey.createdAt), apiKey.id)
    .limit(page.limit)
    .offset(page.offset);
  return { rows: await hydrateScope(rows), total: totals?.total ?? 0 };
}

/**
 * Active grants whose collection ceiling explicitly includes `collectionId`,
 * newest first — surfaced on the collection page's MCP tab so an operator can
 * see what already exposes the collection. Note: `scopeKind:'all'` grants with
 * no ceiling reach every collection globally and are intentionally NOT listed
 * here (they belong on `/api-keys`, not pinned to one collection).
 */
export async function listApiKeysForCollection(collectionId: string): Promise<ApiKeyWithScope[]> {
  const rows = await db
    .select()
    .from(apiKey)
    .where(
      and(
        isNull(apiKey.revokedAt),
        exists(
          db
            .select({ one: sql`1` })
            .from(apiKeyCollection)
            .where(
              and(
                eq(apiKeyCollection.apiKeyId, apiKey.id),
                eq(apiKeyCollection.collectionId, collectionId),
              ),
            ),
        ),
      ),
    )
    .orderBy(desc(apiKey.createdAt), apiKey.id);
  return hydrateScope(rows);
}

/** Distinct origins present, for the origin filter facet + group-by-origin view. */
export async function listApiKeyOrigins(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ origin: apiKey.origin })
    .from(apiKey)
    .orderBy(apiKey.origin);
  return rows.map((r) => r.origin);
}

/** Distinct non-null group labels present, for the group-field autocomplete. */
export async function listApiKeyGroupLabels(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ groupLabel: apiKey.groupLabel })
    .from(apiKey)
    .where(isNotNull(apiKey.groupLabel))
    .orderBy(apiKey.groupLabel);
  return rows.map((r) => r.groupLabel).filter((g): g is string => g !== null);
}

/** Distinct grant tags present, for the tag filter facet + the tag-input suggestions. */
export async function listApiKeyTagOptions(): Promise<{ key: string; label: string }[]> {
  return db
    .selectDistinct({ key: resourceTag.key, label: resourceTag.label })
    .from(resourceTag)
    .where(eq(resourceTag.resourceType, "api_key"))
    .orderBy(resourceTag.label);
}

export async function loadApiKeyById(id: string): Promise<ApiKeyPublic | null> {
  const [row] = await db.select().from(apiKey).where(eq(apiKey.id, id)).limit(1);
  return row ? publicShape(row) : null;
}

export async function loadApiKeyWithScope(id: string): Promise<ApiKeyWithScope | null> {
  const [row] = await db.select().from(apiKey).where(eq(apiKey.id, id)).limit(1);
  if (!row) return null;
  const joins = await db
    .select({ mcpServerId: apiKeyMcpServer.mcpServerId })
    .from(apiKeyMcpServer)
    .where(eq(apiKeyMcpServer.apiKeyId, id));
  const collJoins = await db
    .select({ collectionId: apiKeyCollection.collectionId })
    .from(apiKeyCollection)
    .where(eq(apiKeyCollection.apiKeyId, id));
  const tagRows = await listResourceTags("api_key", [id]);
  const bindings = await loadApiKeyBindings(id);
  return {
    ...publicShape(row),
    scopeKind: row.scopeKind,
    mcpServerIds: joins.map((j) => j.mcpServerId),
    collectionIds: collJoins.map((j) => j.collectionId),
    capabilities: row.capabilityScope ?? null,
    tags: tagRows.map((t) => ({ key: t.key, label: t.label, kind: t.kind })),
    userPolicy: userPolicyFromColumns(row),
    bindings,
  };
}

/**
 * Load a key's request-time enforcement ceiling: its collection set (`null`
 * when no `api_key_collection` rows ⇒ unrestricted) and capability bundles
 * (`null` ⇒ all). Called once per request when the bearer resolves, so the
 * per-request server build can clamp retrieval collections + filter tools by
 * capability without re-querying.
 */
/**
 * Throw if any id doesn't reference an existing Collection — a clean error for
 * the command layer before we lean on the `api_key_collection` FK. No-op for an
 * empty list (unrestricted).
 */
export async function assertCollectionsExist(ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const rows = await db
    .select({ id: collection.id })
    .from(collection)
    .where(inArray(collection.id, ids));
  const found = new Set(rows.map((r) => r.id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw new Error(`collection(s) not found: ${missing.join(", ")}`);
  }
}

export async function resolveApiKeyCeiling(apiKeyId: string): Promise<ApiKeyCeiling> {
  const [row] = await db
    .select({ capabilityScope: apiKey.capabilityScope, toolExposure: apiKey.toolExposure })
    .from(apiKey)
    .where(eq(apiKey.id, apiKeyId))
    .limit(1);
  const collRows = await db
    .select({ collectionId: apiKeyCollection.collectionId })
    .from(apiKeyCollection)
    .where(eq(apiKeyCollection.apiKeyId, apiKeyId));
  return {
    collectionIds: collRows.length > 0 ? collRows.map((r) => r.collectionId) : null,
    capabilities: row?.capabilityScope ?? null,
    toolExposure: row?.toolExposure ?? "flat",
  };
}

/**
 * Load a grant's end-user policy for request-time enforcement. Returns the
 * all-permissive {@link OPEN_USER_POLICY} when the key is missing (the caller
 * has already resolved the bearer, so this is defensive). Called once per
 * request alongside {@link resolveApiKeyCeiling}.
 */
export async function loadApiKeyUserPolicy(apiKeyId: string): Promise<UserPolicy> {
  const [row] = await db
    .select({
      trustForwardedUser: apiKey.trustForwardedUser,
      forwardedHeaderProfile: apiKey.forwardedHeaderProfile,
      requireUser: apiKey.requireUser,
      minAssurance: apiKey.minAssurance,
      userAllowEmails: apiKey.userAllowEmails,
      userAllowDomains: apiKey.userAllowDomains,
      userDenyEmails: apiKey.userDenyEmails,
      allowedTenants: apiKey.allowedTenants,
      ipAllowCidrs: apiKey.ipAllowCidrs,
    })
    .from(apiKey)
    .where(eq(apiKey.id, apiKeyId))
    .limit(1);
  return row ? userPolicyFromColumns(row) : OPEN_USER_POLICY;
}

/** Load a grant's ABAC bindings (role/group → collection tag key). */
export async function loadApiKeyBindings(apiKeyId: string): Promise<ApiKeyUserBinding[]> {
  const rows = await db
    .select({
      claimType: apiKeyUserBinding.claimType,
      claimValue: apiKeyUserBinding.claimValue,
      tagKey: apiKeyUserBinding.tagKey,
    })
    .from(apiKeyUserBinding)
    .where(eq(apiKeyUserBinding.apiKeyId, apiKeyId));
  return rows;
}

/**
 * Everything the MCP request path needs to know about a (key, server) pair,
 * loaded in one row read + three parallel join reads and cached for
 * `AUTH_CACHE_TTL_MS` (see api-key-auth-cache.ts). The ceiling here is the
 * grant's own, **un-narrowed** — ABAC narrowing happens per request via
 * {@link narrowCollectionCeilingForSubject} because it depends on the
 * forwarded end-user identity.
 */
export type ApiKeyMcpGrant = {
  hasAccess: boolean;
  ceiling: ApiKeyCeiling;
  policy: UserPolicy;
  bindings: ApiKeyUserBinding[];
  unmappedUserAccess: "none" | "ceiling";
};

export async function resolveApiKeyMcpGrant(
  apiKeyId: string,
  mcpServerId: string,
): Promise<ApiKeyMcpGrant | null> {
  const cached = getCachedGrant(apiKeyId, mcpServerId);
  if (cached) return cached;

  const [row] = await db
    .select({
      scopeKind: apiKey.scopeKind,
      capabilityScope: apiKey.capabilityScope,
      toolExposure: apiKey.toolExposure,
      unmappedUserAccess: apiKey.unmappedUserAccess,
      trustForwardedUser: apiKey.trustForwardedUser,
      forwardedHeaderProfile: apiKey.forwardedHeaderProfile,
      requireUser: apiKey.requireUser,
      minAssurance: apiKey.minAssurance,
      userAllowEmails: apiKey.userAllowEmails,
      userAllowDomains: apiKey.userAllowDomains,
      userDenyEmails: apiKey.userDenyEmails,
      allowedTenants: apiKey.allowedTenants,
      ipAllowCidrs: apiKey.ipAllowCidrs,
    })
    .from(apiKey)
    .where(eq(apiKey.id, apiKeyId))
    .limit(1);
  if (!row) return null;

  const [serverJoin, serverRows, collRows, bindingRows] = await Promise.all([
    db
      .select({ apiKeyId: apiKeyMcpServer.apiKeyId })
      .from(apiKeyMcpServer)
      .where(
        and(eq(apiKeyMcpServer.apiKeyId, apiKeyId), eq(apiKeyMcpServer.mcpServerId, mcpServerId)),
      )
      .limit(1),
    db
      .select({ templateId: mcpServer.templateId })
      .from(mcpServer)
      .where(eq(mcpServer.id, mcpServerId))
      .limit(1),
    db
      .select({ collectionId: apiKeyCollection.collectionId })
      .from(apiKeyCollection)
      .where(eq(apiKeyCollection.apiKeyId, apiKeyId)),
    loadApiKeyBindings(apiKeyId),
  ]);

  // System endpoints (management, grounding) are never implicitly reachable:
  // a global key gets data endpoints only, matching what the grant UI shows.
  // Reaching a system endpoint requires an explicit api_key_mcp_server row.
  const templateId = serverRows[0]?.templateId ?? null;
  const isSystem = templateId != null && SYSTEM_TEMPLATE_IDS.has(templateId);
  const grant: ApiKeyMcpGrant = {
    hasAccess: (row.scopeKind === "all" && !isSystem) || serverJoin.length > 0,
    ceiling: {
      collectionIds: collRows.length > 0 ? collRows.map((r) => r.collectionId) : null,
      capabilities: row.capabilityScope ?? null,
      toolExposure: row.toolExposure ?? "flat",
    },
    policy: userPolicyFromColumns(row),
    bindings: bindingRows,
    unmappedUserAccess: row.unmappedUserAccess,
  };
  putCachedGrant(apiKeyId, mcpServerId, grant);
  return grant;
}

/**
 * Narrow a resolved key ceiling to what the end-user (subject) may reach via
 * ABAC bindings. No bindings ⇒ ABAC inactive, ceiling returned unchanged. When
 * bindings exist: the subject's role/group claims select collection tag keys →
 * collection ids, **intersected** with the grant ceiling (pure narrowing). A
 * subject matching no binding gets `unmappedUserAccess` (`none` ⇒ no
 * collections; `ceiling` ⇒ the grant's own ceiling). Called once per request
 * after the bearer + policy resolve. Takes the preloaded bindings/unmapped
 * axes (from {@link resolveApiKeyMcpGrant}) — only the `resource_tag` lookup
 * runs live, deliberately uncached: tag edits must narrow on the very next
 * request.
 */
export async function narrowCollectionCeilingForSubject(
  grant: Pick<ApiKeyMcpGrant, "bindings" | "unmappedUserAccess">,
  ceiling: ApiKeyCeiling,
  subject: CallerIdentity | null,
): Promise<ApiKeyCeiling> {
  if (grant.bindings.length === 0) return ceiling;

  const tagKeys = resolveBoundTagKeys(grant.bindings, subject);
  if (tagKeys.length === 0) {
    return grant.unmappedUserAccess === "ceiling" ? ceiling : { ...ceiling, collectionIds: [] };
  }

  const tagged = await listResourceIdsByTagKeys("collection", tagKeys);
  const narrowed =
    ceiling.collectionIds === null
      ? tagged
      : ceiling.collectionIds.filter((id) => tagged.includes(id));
  return { ...ceiling, collectionIds: narrowed };
}

/**
 * Replace a grant's ABAC bindings wholesale (clear + insert). Pass `[]` to
 * remove all bindings (ABAC off). Runs in `tx` when provided so it composes
 * with the scope-replace transaction.
 */
export async function setApiKeyBindings(
  apiKeyId: string,
  bindings: ApiKeyUserBinding[],
  tx: typeof db | Parameters<Parameters<typeof db.transaction>[0]>[0] = db,
): Promise<void> {
  await tx.delete(apiKeyUserBinding).where(eq(apiKeyUserBinding.apiKeyId, apiKeyId));
  if (bindings.length > 0) {
    await tx
      .insert(apiKeyUserBinding)
      .values(bindings.map((b) => ({ apiKeyId, ...b })))
      .onConflictDoNothing();
  }
  // When running inside setApiKeyScope's transaction this fires pre-commit
  // (a concurrent request could refill stale state until the outer commit) —
  // setApiKeyScope's own post-commit bust repairs that window.
  invalidateApiKey(apiKeyId);
}

export type UpdateApiKeyInput = {
  name?: string;
};

export async function updateApiKey(
  id: string,
  input: UpdateApiKeyInput,
): Promise<ApiKeyPublic | null> {
  const patch: Partial<typeof apiKey.$inferInsert> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (Object.keys(patch).length === 0) return loadApiKeyById(id);
  const [row] = await db.update(apiKey).set(patch).where(eq(apiKey.id, id)).returning();
  return row ? publicShape(row) : null;
}

/**
 * Replace the scope rows for a key atomically. Going from `restricted` to
 * `all` drops every join row; going the other way requires at least one
 * mcpServerId.
 */
export async function setApiKeyScope(
  id: string,
  scope: {
    scopeKind: "all" | "restricted";
    mcpServerIds: string[];
    apiAccess: boolean;
    /**
     * Collection ceiling — full replace when provided (empty ⇒ unrestricted,
     * rows cleared). **Omit** to leave the existing collection rows untouched
     * (back-compat callers that only manage the server axis).
     */
    collectionIds?: string[];
    /**
     * Capability ceiling — full replace when provided (`null` ⇒ all
     * capabilities). **Omit** (`undefined`) to leave the column untouched.
     */
    capabilities?: Capability[] | null;
    /** Tool-exposure mode. **Omit** (`undefined`) to leave the column untouched. */
    toolExposure?: "flat" | "discovery" | "code";
    /** End-user policy patch. Only the keys present are rewritten; omit to leave all untouched. */
    userPolicy?: UserPolicyInput;
    /** ABAC bindings — full replace when provided ([] clears). Omit to leave untouched. */
    bindings?: ApiKeyUserBinding[];
  },
): Promise<ApiKeyWithScope | null> {
  if (scope.scopeKind === "restricted" && scope.mcpServerIds.length === 0 && !scope.apiAccess) {
    throw new Error("key must have at least one access grant (MCP servers or API)");
  }
  if (scope.scopeKind === "restricted" && scope.mcpServerIds.length === 0) {
    throw new Error("restricted scope requires at least one mcpServerId");
  }
  const result = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(apiKey)
      .set({
        scopeKind: scope.scopeKind,
        apiAccess: scope.apiAccess,
        // Only rewrite the capability column when the caller passed it.
        ...(scope.capabilities !== undefined ? { capabilityScope: scope.capabilities } : {}),
        // Only rewrite tool-exposure when the caller passed it.
        ...(scope.toolExposure !== undefined ? { toolExposure: scope.toolExposure } : {}),
        // Only rewrite the policy columns the caller passed.
        ...(scope.userPolicy ? userPolicyPatch(scope.userPolicy) : {}),
      })
      .where(eq(apiKey.id, id))
      .returning();
    if (!updated) return null;
    await tx.delete(apiKeyMcpServer).where(eq(apiKeyMcpServer.apiKeyId, id));
    if (scope.scopeKind === "restricted" && scope.mcpServerIds.length > 0) {
      await tx.insert(apiKeyMcpServer).values(
        scope.mcpServerIds.map((mcpServerId) => ({
          apiKeyId: id,
          mcpServerId,
        })),
      );
    }
    // Only touch the collection axis when the caller passed it (full replace).
    if (scope.collectionIds !== undefined) {
      await tx.delete(apiKeyCollection).where(eq(apiKeyCollection.apiKeyId, id));
      if (scope.collectionIds.length > 0) {
        await tx.insert(apiKeyCollection).values(
          scope.collectionIds.map((collectionId) => ({
            apiKeyId: id,
            collectionId,
          })),
        );
      }
    }
    // Only touch the ABAC bindings when the caller passed them (full replace).
    if (scope.bindings !== undefined) {
      await setApiKeyBindings(id, scope.bindings, tx);
    }
    // Re-read the axes so the returned shape always reflects the persisted
    // state (whether or not this call rewrote them).
    const collRows = await tx
      .select({ collectionId: apiKeyCollection.collectionId })
      .from(apiKeyCollection)
      .where(eq(apiKeyCollection.apiKeyId, id));
    const tagRows = await tx
      .select({ key: resourceTag.key, label: resourceTag.label, kind: resourceTag.kind })
      .from(resourceTag)
      .where(and(eq(resourceTag.resourceType, "api_key"), eq(resourceTag.resourceId, id)));
    const bindingRows = await tx
      .select({
        claimType: apiKeyUserBinding.claimType,
        claimValue: apiKeyUserBinding.claimValue,
        tagKey: apiKeyUserBinding.tagKey,
      })
      .from(apiKeyUserBinding)
      .where(eq(apiKeyUserBinding.apiKeyId, id));
    return {
      ...publicShape(updated),
      scopeKind: updated.scopeKind,
      mcpServerIds: scope.scopeKind === "restricted" ? scope.mcpServerIds : [],
      collectionIds: collRows.map((r) => r.collectionId),
      capabilities: updated.capabilityScope ?? null,
      tags: tagRows,
      userPolicy: userPolicyFromColumns(updated),
      bindings: bindingRows,
    };
  });
  // After commit, so a concurrent request can't refill the cache from
  // pre-commit state between the bust and the commit.
  invalidateApiKey(id);
  return result;
}

/**
 * Patch a grant's grouping axis — its `origin` and/or `groupLabel`. Pass
 * `groupLabel: null` to move it to the Ungrouped bucket; omit a field to leave
 * it untouched. Tags are managed separately (see `setApiKeyTagsCommand`).
 */
export async function setApiKeyGrouping(
  id: string,
  input: { origin?: string; groupLabel?: string | null },
): Promise<ApiKeyPublic | null> {
  const patch: Partial<typeof apiKey.$inferInsert> = {};
  if (input.origin !== undefined) patch.origin = input.origin;
  if (input.groupLabel !== undefined) patch.groupLabel = input.groupLabel;
  if (Object.keys(patch).length === 0) return loadApiKeyById(id);
  const [row] = await db.update(apiKey).set(patch).where(eq(apiKey.id, id)).returning();
  return row ? publicShape(row) : null;
}

/**
 * Mint a fresh secret for an existing key, overwriting hash/preview/prefix
 * atomically. The previous cleartext stops verifying on the next request.
 * Scope rows are preserved.
 */
export async function rotateApiKey(id: string): Promise<ApiKeyWithCleartext | null> {
  const bearer = await mintBearer();
  const [row] = await db
    .update(apiKey)
    .set({
      tokenHash: bearer.hash,
      tokenPreview: bearer.preview,
      tokenLookupPrefix: prefixOf(bearer.cleartext),
      revokedAt: null,
    })
    .where(eq(apiKey.id, id))
    .returning();
  if (!row) return null;
  invalidateApiKey(id);
  return { ...publicShape(row), cleartext: bearer.cleartext };
}

export async function revokeApiKey(id: string): Promise<ApiKeyPublic | null> {
  const [row] = await db
    .update(apiKey)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKey.id, id), isNull(apiKey.revokedAt)))
    .returning();
  if (row) invalidateApiKey(id);
  return row ? publicShape(row) : null;
}

export async function deleteApiKey(id: string): Promise<boolean> {
  const deleted = await db.delete(apiKey).where(eq(apiKey.id, id)).returning({ id: apiKey.id });
  if (deleted.length > 0) invalidateApiKey(id);
  return deleted.length > 0;
}

/**
 * Resolve an inbound bearer string to an api_key id. Two-stage lookup:
 *   1. Indexed equality on `token_lookup_prefix = first 12 chars`.
 *   2. Argon2-verify each candidate's stored hash against the full candidate.
 * Falls back to scanning rows with `token_lookup_prefix = ''` for migrated
 * legacy keys whose plaintext we never recorded.
 *
 * Returns `null` when no row matches, the matching row is revoked, or the
 * argon2 verify fails on every candidate.
 *
 * Side-effect on success: fire-and-forget update of `last_used_at`,
 * debounced server-side to ≥1/min via a `WHERE` predicate on the column.
 * Failures are swallowed — `last_used_at` is a usability hint, never a
 * correctness invariant.
 */
export type ResolvedApiKey = { apiKeyId: string; apiAccess: boolean; provisioning: boolean };

export async function resolveApiKey(candidate: string): Promise<ResolvedApiKey | null> {
  if (candidate.length < TOKEN_LOOKUP_PREFIX_LEN) return null;

  // Hot-path cache: skips the argon2 verify (the dominant per-call cost) for
  // repeat presentations of the same cleartext. Rotate/revoke/delete bust the
  // entry, so revocation stays immediate (see api-key-auth-cache.ts).
  const cacheKey = bearerCacheKey(candidate);
  const cached = getCachedBearer(cacheKey);
  if (cached) {
    if (cached.shouldTouchLastUsed) void touchLastUsed(cached.value.apiKeyId);
    return cached.value;
  }

  const prefix = prefixOf(candidate);

  // Indexed equality probe only: an invalid random token misses the prefix
  // index and costs no argon2 verify at all, so failed-bearer floods can't
  // burn CPU. (The former empty-prefix fallback bucket for keys migrated from
  // the legacy per-MCP scheme verified EVERY such row per miss — removed,
  // pre-production there are no migrated rows.)
  const rows = await db
    .select({
      id: apiKey.id,
      tokenHash: apiKey.tokenHash,
      tokenLookupPrefix: apiKey.tokenLookupPrefix,
      revokedAt: apiKey.revokedAt,
      apiAccess: apiKey.apiAccess,
      provisioning: apiKey.provisioning,
    })
    .from(apiKey)
    .where(eq(apiKey.tokenLookupPrefix, prefix));

  for (const row of rows) {
    if (row.revokedAt) continue;
    if (await verifyBearer(row.tokenHash, candidate)) {
      void touchLastUsed(row.id);
      const resolved = {
        apiKeyId: row.id,
        apiAccess: row.apiAccess,
        provisioning: row.provisioning,
      };
      putCachedBearer(cacheKey, resolved);
      return resolved;
    }
  }
  return null;
}

async function touchLastUsed(id: string): Promise<void> {
  try {
    await db
      .update(apiKey)
      .set({ lastUsedAt: new Date() })
      .where(
        and(
          eq(apiKey.id, id),
          or(isNull(apiKey.lastUsedAt), lt(apiKey.lastUsedAt, sql`now() - ${LAST_USED_DEBOUNCE}`)),
        ),
      );
  } catch {
    // best-effort
  }
}

/**
 * True if the given api_key may access the given mcp_server: either the
 * key is global (`scope_kind='all'`) or there's an explicit join row.
 * Resolves a revoked-key check is the caller's responsibility — `resolveApiKey`
 * already filters revoked rows out.
 */
export async function apiKeyHasAccessToMcp(
  apiKeyId: string,
  mcpServerId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ scopeKind: apiKey.scopeKind })
    .from(apiKey)
    .where(eq(apiKey.id, apiKeyId))
    .limit(1);
  if (!row) return false;
  if (row.scopeKind === "all") {
    // Same system-endpoint carve-out as resolveApiKeyMcpGrant: global scope
    // covers data endpoints only; management/grounding need an explicit join.
    const [server] = await db
      .select({ templateId: mcpServer.templateId })
      .from(mcpServer)
      .where(eq(mcpServer.id, mcpServerId))
      .limit(1);
    const isSystem = server?.templateId != null && SYSTEM_TEMPLATE_IDS.has(server.templateId);
    if (!isSystem) return true;
  }
  const [join] = await db
    .select({ apiKeyId: apiKeyMcpServer.apiKeyId })
    .from(apiKeyMcpServer)
    .where(
      and(eq(apiKeyMcpServer.apiKeyId, apiKeyId), eq(apiKeyMcpServer.mcpServerId, mcpServerId)),
    )
    .limit(1);
  return !!join;
}

export async function apiKeyHasAccessToDataSource(
  apiKeyId: string,
  dataSourceId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ scopeKind: apiKey.scopeKind })
    .from(apiKey)
    .where(eq(apiKey.id, apiKeyId))
    .limit(1);
  if (!row) return false;
  if (row.scopeKind === "all") return true;
  const [join] = await db
    .select({ apiKeyId: apiKeyDataSource.apiKeyId })
    .from(apiKeyDataSource)
    .where(
      and(eq(apiKeyDataSource.apiKeyId, apiKeyId), eq(apiKeyDataSource.dataSourceId, dataSourceId)),
    )
    .limit(1);
  return !!join;
}

/** The data-source ids a restricted key is explicitly granted access to. */
export async function getApiKeyDataSources(id: string): Promise<string[]> {
  const rows = await db
    .select({ dataSourceId: apiKeyDataSource.dataSourceId })
    .from(apiKeyDataSource)
    .where(eq(apiKeyDataSource.apiKeyId, id));
  return rows.map((r) => r.dataSourceId);
}

/**
 * Replace a key's data-source grants with the given set (idempotent). Returns
 * the stored ids, or null when the key id is unknown. `scope_kind='all'` keys
 * ignore these grants (they reach every source) — the grants only matter for
 * `restricted` keys.
 */
export async function setApiKeyDataSources(
  id: string,
  dataSourceIds: string[],
): Promise<string[] | null> {
  const [exists] = await db
    .select({ id: apiKey.id })
    .from(apiKey)
    .where(eq(apiKey.id, id))
    .limit(1);
  if (!exists) return null;
  const unique = [...new Set(dataSourceIds)];
  await db.transaction(async (tx) => {
    await tx.delete(apiKeyDataSource).where(eq(apiKeyDataSource.apiKeyId, id));
    if (unique.length > 0) {
      await tx
        .insert(apiKeyDataSource)
        .values(unique.map((dataSourceId) => ({ apiKeyId: id, dataSourceId })));
    }
  });
  return unique;
}

/**
 * List the api_keys that may authorize requests to the given mcp_server:
 * every `scope_kind='all'` key plus every key with an explicit join row.
 * Used by the MCP detail page's "Keys with access" panel.
 */
export async function listApiKeysForMcpServer(mcpServerId: string): Promise<ApiKeyPublic[]> {
  const rows = await db
    .selectDistinct({
      id: apiKey.id,
      name: apiKey.name,
      tokenHash: apiKey.tokenHash,
      tokenPreview: apiKey.tokenPreview,
      tokenLookupPrefix: apiKey.tokenLookupPrefix,
      scopeKind: apiKey.scopeKind,
      apiAccess: apiKey.apiAccess,
      toolExposure: apiKey.toolExposure,
      capabilityScope: apiKey.capabilityScope,
      provisioning: apiKey.provisioning,
      origin: apiKey.origin,
      groupLabel: apiKey.groupLabel,
      trustForwardedUser: apiKey.trustForwardedUser,
      forwardedHeaderProfile: apiKey.forwardedHeaderProfile,
      requireUser: apiKey.requireUser,
      minAssurance: apiKey.minAssurance,
      userAllowEmails: apiKey.userAllowEmails,
      userAllowDomains: apiKey.userAllowDomains,
      userDenyEmails: apiKey.userDenyEmails,
      allowedTenants: apiKey.allowedTenants,
      ipAllowCidrs: apiKey.ipAllowCidrs,
      unmappedUserAccess: apiKey.unmappedUserAccess,
      createdAt: apiKey.createdAt,
      lastUsedAt: apiKey.lastUsedAt,
      revokedAt: apiKey.revokedAt,
    })
    .from(apiKey)
    .leftJoin(apiKeyMcpServer, eq(apiKey.id, apiKeyMcpServer.apiKeyId))
    .where(or(eq(apiKey.scopeKind, "all"), eq(apiKeyMcpServer.mcpServerId, mcpServerId)))
    .orderBy(apiKey.createdAt);
  return rows.map(publicShape);
}

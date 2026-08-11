/**
 * Service layer for `api_key` — the **Access grant**, THE access object. A
 * grant is a first-class bearer credential operators mint from `/api-keys`;
 * its reach is its `surfaces` (where the bearer is valid: mcp / rest /
 * provisioning / chat) intersected with its collection ceiling
 * (`api_key_collection`), capability ceiling (`capabilityScope`), and the
 * end-user plane. Any `api_key`-mode MCP endpoint accepts any grant whose
 * surfaces include `mcp` — endpoints carry no per-grant access decisions.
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
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { SQL } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  apiKey,
  apiKeyCollection,
  apiKeyDataSource,
  apiKeyUserBinding,
  collection,
  grantTargetBinding,
  mcpServer,
  resourceTag,
  serviceChannel,
} from "@/lib/db/schema";
import { assertValidSurfaces, type ApiKeySurface } from "@/lib/auth/surfaces";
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
import { resolveBoundTagKeys, type ApiKeyUserBinding } from "@/lib/auth/identity/bindings";
import type { CallerIdentity } from "@/lib/auth/oauth/types";

export type ApiKeyRow = typeof apiKey.$inferSelect;

/** What an unmapped end-user gets when ABAC bindings exist. */
export type UnmappedUserAccess = "none" | "ceiling";

/**
 * Build the insert/update patch for the unmapped-user fallback. Only written
 * when the caller passes it, so insert/update leave it at the column default.
 */
function unmappedUserAccessPatch(
  value: UnmappedUserAccess | undefined,
): Partial<typeof apiKey.$inferInsert> {
  return value !== undefined ? { unmappedUserAccess: value } : {};
}

export type ApiKeyPublic = Omit<ApiKeyRow, "tokenHash" | "tokenLookupPrefix" | "capabilityScope">;

/** A freeform user/system tag on a grant (mirrors `resource_tag`). */
export type ApiKeyTag = { key: string; label: string; kind: "system" | "user" };

export type ApiKeyWithScope = ApiKeyPublic & {
  /**
   * Collection ceiling, tri-state. `null` ⇒ unrestricted (every collection,
   * now and future). An array ⇒ the key's retrieval is clamped to exactly
   * these ids, **including the empty array**, which is a real ceiling reaching
   * no corpus at all. See `api_key.collections_unrestricted`.
   */
  collectionIds: string[] | null;
  /** Capability ceiling. `null` ⇒ all capabilities; otherwise the granted bundles. */
  capabilities: Capability[] | null;
  /**
   * Content-tag slice of the knowledge axis (avgränsning). `null` ⇒ no slice
   * (the whole reachable corpus). Non-empty ⇒ retrieval is limited to content
   * carrying ANY of these vocabulary keys (document or owning source).
   */
  knowledgeTags: string[] | null;
  /** Freeform tags from `resource_tag` (`resourceType='api_key'`). */
  tags: ApiKeyTag[];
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
  /**
   * Where the delivery runs: a `grant_target_binding.targetType` (provisioned
   * to an integration), `chat` (owned by a completion endpoint), or `none`
   * (headless — no binding, no chat surface). Omitted ⇒ all.
   */
  destination?: string;
  /**
   * Service ownership: a `service.id` (channels of that service) or `none`
   * (standalone grants — not a channel of any service). Omitted ⇒ all.
   */
  service?: string;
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
   * Content-tag slice of the knowledge axis (`api_key.knowledge_tags`):
   * ANY-of vocabulary keys, `null`/absent ⇒ no slice. Stamped onto every
   * tag-capable retrieval tool as its `tags` ceiling at build time.
   */
  knowledgeTags?: string[] | null;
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
  /**
   * Where the bearer is valid (`mcp` / `rest` / `provisioning` / `chat`).
   * Defaults to `["mcp", "rest"]`. `provisioning` and `chat` are exclusive
   * (see `assertValidSurfaces`).
   */
  surfaces?: ApiKeySurface[];
  /**
   * Collection ceiling. Omit or `null` ⇒ unrestricted. An array (including the
   * EMPTY array) is an explicit ceiling: the key's retrieval tools are clamped
   * to exactly these collection ids at request time, and `[]` clamps to nothing.
   */
  collectionIds?: string[] | null;
  /** Capability ceiling. Omit ⇒ all capabilities; otherwise the granted bundles. */
  capabilities?: Capability[];
  /** Content-tag slice (avgränsning). Omit/null/empty ⇒ no slice. */
  knowledgeTags?: string[] | null;
  /** Who minted this grant (the navigation origin). Defaults to `"manual"`. */
  origin?: string;
  /** Grouping bucket (parent object). Omit / null ⇒ Ungrouped. */
  groupLabel?: string | null;
  /** Freeform tags to attach on create (`kind='user'`). */
  tags?: { key: string; label: string }[];
  /** ABAC role/group → collection-tag bindings. Omit ⇒ none (ABAC inactive). */
  bindings?: ApiKeyUserBinding[];
  /** What an unmapped end-user gets when bindings exist. Omit ⇒ `none`. */
  unmappedUserAccess?: UnmappedUserAccess;
  /** Lineage: the grant this was duplicated from (set by `duplicateApiKey`). */
  derivedFromApiKeyId?: string | null;
};

/**
 * Mint a fresh key + cleartext and persist hash/preview/prefix. Cleartext is
 * returned exactly once; callers must show it to the operator immediately and
 * rely on rotation for any future need.
 */
export async function createApiKey(input: CreateApiKeyInput): Promise<ApiKeyWithCleartext> {
  const surfaces = input.surfaces ?? ["mcp", "rest"];
  assertValidSurfaces(surfaces);
  const collectionIds = input.collectionIds ?? null;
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
        surfaces,
        capabilityScope: capabilities,
        collectionsUnrestricted: collectionIds === null,
        knowledgeTags: input.knowledgeTags?.length ? input.knowledgeTags : null,
        origin: input.origin ?? "manual",
        groupLabel: input.groupLabel ?? null,
        derivedFromApiKeyId: input.derivedFromApiKeyId ?? null,
        ...unmappedUserAccessPatch(input.unmappedUserAccess),
      })
      .returning();
    if (!inserted) throw new Error("api_key insert returned no row");
    if (collectionIds !== null && collectionIds.length > 0) {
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
 * Hydrate a page of raw `api_key` rows into `ApiKeyWithScope` — the collection
 * ceiling, ABAC bindings, and the freeform tags, fetched for exactly this
 * page's ids (so the payload stays small even at thousands of grants).
 */
async function hydrateScope(rows: ApiKeyRow[]): Promise<ApiKeyWithScope[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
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
  const collByKey = new Map<string, string[]>();
  for (const j of collJoins) {
    const arr = collByKey.get(j.apiKeyId) ?? [];
    arr.push(j.collectionId);
    collByKey.set(j.apiKeyId, arr);
  }
  const tagByKey = groupTagsByResourceId(tagRows);
  return rows.map((r) => ({
    ...publicShape(r),
    collectionIds: r.collectionsUnrestricted ? null : (collByKey.get(r.id) ?? []),
    capabilities: r.capabilityScope ?? null,
    tags: (tagByKey.get(r.id) ?? []).map((t) => ({ key: t.key, label: t.label, kind: t.kind })),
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
  if (filter.destination) {
    const anyBinding = db
      .select({ one: sql`1` })
      .from(grantTargetBinding)
      .where(eq(grantTargetBinding.apiKeyId, apiKey.id));
    if (filter.destination === "none") {
      conds.push(notExists(anyBinding));
    } else {
      conds.push(
        exists(
          db
            .select({ one: sql`1` })
            .from(grantTargetBinding)
            .where(
              and(
                eq(grantTargetBinding.apiKeyId, apiKey.id),
                // sql`` comparison: the column is typed as today's vendor union,
                // but the facet value is deployment data (any targetType string).
                sql`${grantTargetBinding.targetType} = ${filter.destination}`,
              ),
            ),
        ),
      );
    }
  }
  if (filter.service) {
    const anyChannel = db
      .select({ one: sql`1` })
      .from(serviceChannel)
      .where(eq(serviceChannel.apiKeyId, apiKey.id));
    if (filter.service === "none") {
      conds.push(notExists(anyChannel));
    } else {
      conds.push(
        exists(
          db
            .select({ one: sql`1` })
            .from(serviceChannel)
            .where(
              and(
                eq(serviceChannel.apiKeyId, apiKey.id),
                eq(serviceChannel.serviceId, filter.service),
              ),
            ),
        ),
      );
    }
  }
  return conds;
}

/**
 * Which destination facet values exist in this deployment: the distinct
 * `grant_target_binding.targetType`s. `none` is always offered by the caller.
 * Keeps the panel's destination filter integration-aware instead of listing
 * vendors that were never paired.
 */
export async function listGrantDestinationTypes(): Promise<string[]> {
  const bindingTypes = await db
    .selectDistinct({ targetType: grantTargetBinding.targetType })
    .from(grantTargetBinding);
  return bindingTypes.map((r) => r.targetType).sort();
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
 * see what already exposes the collection. Note: grants with no ceiling reach
 * every collection globally and are intentionally NOT listed here (they belong
 * on `/api-keys`, not pinned to one collection).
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

/**
 * Active grants whose ceiling REACHES `collectionId` — explicit
 * `api_key_collection` rows plus unrestricted grants (no rows at all ⇒ the key
 * reaches every collection). The delivered-status counterpart of
 * `listApiKeysForCollection`, which deliberately excludes unrestricted grants
 * for its pinned-to-one-space listing.
 */
export async function listGrantsReachingCollection(
  collectionId: string,
): Promise<ApiKeyWithScope[]> {
  const rows = await db
    .select()
    .from(apiKey)
    .where(
      and(
        isNull(apiKey.revokedAt),
        or(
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
          notExists(
            db
              .select({ one: sql`1` })
              .from(apiKeyCollection)
              .where(eq(apiKeyCollection.apiKeyId, apiKey.id)),
          ),
        ),
      ),
    )
    .orderBy(desc(apiKey.createdAt), apiKey.id);
  return hydrateScope(rows);
}

/** Count of non-revoked grants — the dashboard's Åtkomster KPI. */
export async function countActiveApiKeys(): Promise<number> {
  const [row] = await db.select({ total: count() }).from(apiKey).where(isNull(apiKey.revokedAt));
  return row?.total ?? 0;
}

/**
 * Count of ALL grants, revoked included — the Åtkomster page's zero-state
 * gate (a revoked grant still renders in the list panel, so only a truly empty
 * table shows the first-delivery explainer).
 */
export async function countApiKeys(): Promise<number> {
  const [row] = await db.select({ total: count() }).from(apiKey);
  return row?.total ?? 0;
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
  const collJoins = await db
    .select({ collectionId: apiKeyCollection.collectionId })
    .from(apiKeyCollection)
    .where(eq(apiKeyCollection.apiKeyId, id));
  const tagRows = await listResourceTags("api_key", [id]);
  const bindings = await loadApiKeyBindings(id);
  return {
    ...publicShape(row),
    collectionIds: row.collectionsUnrestricted ? null : collJoins.map((j) => j.collectionId),
    capabilities: row.capabilityScope ?? null,
    tags: tagRows.map((t) => ({ key: t.key, label: t.label, kind: t.kind })),
    bindings,
  };
}

/**
 * Clone a grant's CONFIG into a new grant with its own fresh token — the
 * "duplicate" primitive. Copies the source's scope (collections, capabilities,
 * surfaces, ABAC bindings, push-source ceiling), grouping (origin + group +
 * user tags), and unmapped-access policy; mints a NEW bearer so the source's
 * existing consumers are never disturbed. The clone is born unprovisioned and
 * carries `derivedFromApiKeyId` back to the source. Returns the new grant +
 * one-time cleartext, or null when the source id is unknown.
 */
export async function duplicateApiKey(
  sourceId: string,
  opts: { name?: string } = {},
): Promise<ApiKeyWithCleartext | null> {
  const src = await loadApiKeyWithScope(sourceId);
  if (!src) return null;
  const dataSourceIds = await getApiKeyDataSources(sourceId);
  const created = await createApiKey({
    name: opts.name?.trim() || `${src.name} (copy)`,
    surfaces: src.surfaces,
    collectionIds: src.collectionIds,
    capabilities: src.capabilities ?? undefined,
    knowledgeTags: src.knowledgeTags,
    origin: src.origin,
    groupLabel: src.groupLabel,
    // Only user-authored tags follow the config; system tags are re-derived.
    tags: src.tags.filter((t) => t.kind === "user").map((t) => ({ key: t.key, label: t.label })),
    bindings: src.bindings,
    unmappedUserAccess: src.unmappedUserAccess,
    derivedFromApiKeyId: sourceId,
  });
  // The push-source ceiling lives in its own table (not a createApiKey field).
  if (dataSourceIds.length > 0) await setApiKeyDataSources(created.id, dataSourceIds);
  return created;
}

/**
 * The grants related to this one by duplication lineage: its source (when it is
 * itself a copy) and every copy made FROM it. Backs the grant page's "copied
 * from X" / "N copies" transparency.
 */
export async function listRelatedGrants(
  apiKeyId: string,
): Promise<{ parent: ApiKeyPublic | null; copies: ApiKeyPublic[] }> {
  const [self] = await db.select().from(apiKey).where(eq(apiKey.id, apiKeyId)).limit(1);
  if (!self) return { parent: null, copies: [] };
  const [parentRow] = self.derivedFromApiKeyId
    ? await db.select().from(apiKey).where(eq(apiKey.id, self.derivedFromApiKeyId)).limit(1)
    : [];
  const copyRows = await db
    .select()
    .from(apiKey)
    .where(eq(apiKey.derivedFromApiKeyId, apiKeyId))
    .orderBy(desc(apiKey.createdAt));
  return {
    parent: parentRow ? publicShape(parentRow) : null,
    copies: copyRows.map(publicShape),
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
    .select({
      capabilityScope: apiKey.capabilityScope,
      collectionsUnrestricted: apiKey.collectionsUnrestricted,
      knowledgeTags: apiKey.knowledgeTags,
    })
    .from(apiKey)
    .where(eq(apiKey.id, apiKeyId))
    .limit(1);
  const collRows = await db
    .select({ collectionId: apiKeyCollection.collectionId })
    .from(apiKeyCollection)
    .where(eq(apiKeyCollection.apiKeyId, apiKeyId));
  return {
    collectionIds: row?.collectionsUnrestricted ? null : collRows.map((r) => r.collectionId),
    capabilities: row?.capabilityScope ?? null,
    knowledgeTags: row?.knowledgeTags?.length ? row.knowledgeTags : null,
  };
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
 * Everything the MCP request path needs to know about a grant, loaded in one
 * row read + two parallel join reads and cached for `AUTH_CACHE_TTL_MS` (see
 * api-key-auth-cache.ts). The ceiling here is the grant's own, **un-narrowed**
 * — ABAC narrowing happens per request via
 * {@link narrowCollectionCeilingForSubject} because it depends on the
 * forwarded end-user identity. There is no per-server access decision: the
 * `mcp` surface (checked by the route from `resolveApiKey`) is the only gate
 * in front of an endpoint.
 */
export type ApiKeyGrant = {
  ceiling: ApiKeyCeiling;
  bindings: ApiKeyUserBinding[];
  unmappedUserAccess: UnmappedUserAccess;
};

export async function resolveApiKeyGrant(apiKeyId: string): Promise<ApiKeyGrant | null> {
  const cached = getCachedGrant(apiKeyId);
  if (cached) return cached;

  const [row] = await db
    .select({
      capabilityScope: apiKey.capabilityScope,
      collectionsUnrestricted: apiKey.collectionsUnrestricted,
      knowledgeTags: apiKey.knowledgeTags,
      unmappedUserAccess: apiKey.unmappedUserAccess,
    })
    .from(apiKey)
    .where(eq(apiKey.id, apiKeyId))
    .limit(1);
  if (!row) return null;

  const [collRows, bindingRows] = await Promise.all([
    db
      .select({ collectionId: apiKeyCollection.collectionId })
      .from(apiKeyCollection)
      .where(eq(apiKeyCollection.apiKeyId, apiKeyId)),
    loadApiKeyBindings(apiKeyId),
  ]);

  const grant: ApiKeyGrant = {
    ceiling: {
      collectionIds: row.collectionsUnrestricted ? null : collRows.map((r) => r.collectionId),
      capabilities: row.capabilityScope ?? null,
      knowledgeTags: row.knowledgeTags?.length ? row.knowledgeTags : null,
    },
    bindings: bindingRows,
    unmappedUserAccess: row.unmappedUserAccess,
  };
  putCachedGrant(apiKeyId, grant);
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
 * axes (from {@link resolveApiKeyGrant}) — only the `resource_tag` lookup
 * runs live, deliberately uncached: tag edits must narrow on the very next
 * request.
 */
export async function narrowCollectionCeilingForSubject(
  grant: Pick<ApiKeyGrant, "bindings" | "unmappedUserAccess">,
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
 * Replace a key's scope atomically. Every axis is a full replace when
 * provided; omit an axis to leave it untouched.
 */
export async function setApiKeyScope(
  id: string,
  scope: {
    /** Surfaces — full replace when provided. **Omit** to leave untouched. */
    surfaces?: ApiKeySurface[];
    /**
     * Collection ceiling — full replace when provided. `null` ⇒ unrestricted
     * (rows cleared, flag set); an array ⇒ exactly those ids, and `[]` is an
     * explicit empty ceiling, NOT "everything". **Omit** (`undefined`) to leave
     * the existing collection axis untouched.
     */
    collectionIds?: string[] | null;
    /**
     * Capability ceiling — full replace when provided (`null` ⇒ all
     * capabilities). **Omit** (`undefined`) to leave the column untouched.
     */
    capabilities?: Capability[] | null;
    /**
     * Content-tag slice (avgränsning) — full replace when provided. `null` OR
     * `[]` ⇒ no slice (whole reachable corpus; empty normalizes to NULL — an
     * empty reach is expressed on the collection axis). **Omit** to leave
     * untouched.
     */
    knowledgeTags?: string[] | null;
    /** ABAC bindings — full replace when provided ([] clears). Omit to leave untouched. */
    bindings?: ApiKeyUserBinding[];
    /** Unmapped-user fallback. Omit to leave untouched. */
    unmappedUserAccess?: UnmappedUserAccess;
  },
): Promise<ApiKeyWithScope | null> {
  if (scope.surfaces !== undefined) assertValidSurfaces(scope.surfaces);
  const result = await db.transaction(async (tx) => {
    // Scalar columns only — the collection/binding axes are child tables handled
    // below. Built conditionally so omitted axes stay untouched.
    const scalarPatch = {
      // Only rewrite the surfaces when the caller passed them.
      ...(scope.surfaces !== undefined ? { surfaces: scope.surfaces } : {}),
      // Only rewrite the capability column when the caller passed it.
      ...(scope.capabilities !== undefined ? { capabilityScope: scope.capabilities } : {}),
      // The collection axis is a child table, but its tri-state flag is a
      // scalar — rewrite both together or `[]` would read as unrestricted.
      ...(scope.collectionIds !== undefined
        ? { collectionsUnrestricted: scope.collectionIds === null }
        : {}),
      // Only rewrite the tag slice when the caller passed it ([] ⇒ NULL).
      ...(scope.knowledgeTags !== undefined
        ? { knowledgeTags: scope.knowledgeTags?.length ? scope.knowledgeTags : null }
        : {}),
      // Only rewrite the unmapped-user fallback when the caller passed it.
      ...unmappedUserAccessPatch(scope.unmappedUserAccess),
    };
    // Nothing to rewrite (e.g. a bindings-only change) touches no scalar column —
    // skip the UPDATE entirely (an empty `.set({})` throws) and just load the row.
    const [updated] =
      Object.keys(scalarPatch).length > 0
        ? await tx.update(apiKey).set(scalarPatch).where(eq(apiKey.id, id)).returning()
        : await tx.select().from(apiKey).where(eq(apiKey.id, id));
    if (!updated) return null;
    // Only touch the collection axis when the caller passed it (full replace).
    if (scope.collectionIds !== undefined) {
      await tx.delete(apiKeyCollection).where(eq(apiKeyCollection.apiKeyId, id));
      if (scope.collectionIds !== null && scope.collectionIds.length > 0) {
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
      collectionIds: updated.collectionsUnrestricted ? null : collRows.map((r) => r.collectionId),
      capabilities: updated.capabilityScope ?? null,
      knowledgeTags: updated.knowledgeTags?.length ? updated.knowledgeTags : null,
      tags: tagRows,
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
  if (row) {
    // A revoked grant can no longer scope anything: detach it as the backing
    // grant of any oauth-mode endpoint (`mcp_server.grant_id`). Leaving it
    // would keep the endpoint's seat occupied against re-provisioning, and on
    // the wire an unresolvable backing grant falls back to unscoped access —
    // strictly wider than the revoked grant's ceiling.
    await db.update(mcpServer).set({ grantId: null }).where(eq(mcpServer.grantId, id));
    invalidateApiKey(id);
  }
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
 * A candidate matching no prefix costs no argon2 work, so failed-bearer
 * floods stay cheap. (The former empty-prefix fallback bucket for keys
 * migrated from the legacy per-MCP scheme is gone — pre-production there
 * are no migrated rows.)
 *
 * Returns `null` when no row matches, the matching row is revoked, or the
 * argon2 verify fails on every candidate.
 *
 * Side-effect on success: fire-and-forget update of `last_used_at`,
 * debounced server-side to ≥1/min via a `WHERE` predicate on the column.
 * Failures are swallowed — `last_used_at` is a usability hint, never a
 * correctness invariant.
 */
export type ResolvedApiKey = { apiKeyId: string; surfaces: ApiKeySurface[] };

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

  const rows = await db
    .select({
      id: apiKey.id,
      tokenHash: apiKey.tokenHash,
      tokenLookupPrefix: apiKey.tokenLookupPrefix,
      revokedAt: apiKey.revokedAt,
      surfaces: apiKey.surfaces,
    })
    .from(apiKey)
    .where(eq(apiKey.tokenLookupPrefix, prefix));

  for (const row of rows) {
    if (row.revokedAt) continue;
    if (await verifyBearer(row.tokenHash, candidate)) {
      void touchLastUsed(row.id);
      const resolved = { apiKeyId: row.id, surfaces: row.surfaces };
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
 * True if the given api_key may push to the given data source. Mirrors the
 * collection-ceiling rule: **no `api_key_data_source` rows ⇒ unrestricted**;
 * rows present ⇒ exactly those sources.
 */
export async function apiKeyHasAccessToDataSource(
  apiKeyId: string,
  dataSourceId: string,
): Promise<boolean> {
  const rows = await db
    .select({ dataSourceId: apiKeyDataSource.dataSourceId })
    .from(apiKeyDataSource)
    .where(eq(apiKeyDataSource.apiKeyId, apiKeyId));
  if (rows.length === 0) return true;
  return rows.some((r) => r.dataSourceId === dataSourceId);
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
 * the stored ids, or null when the key id is unknown. No rows ⇒ the key
 * reaches every push source (mirrors the collection ceiling); rows ⇒ exactly
 * those.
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
 * The active grants whose bearer authorizes on `api_key`-mode MCP endpoints —
 * i.e. every non-revoked key carrying the `mcp` surface. There is no
 * per-endpoint access list anymore; what such a grant *sees* on a given
 * endpoint is its own collection/capability ceiling. Used by the endpoint
 * detail page's grants panel.
 */
export async function listMcpSurfaceApiKeys(): Promise<ApiKeyPublic[]> {
  const rows = await db
    .select()
    .from(apiKey)
    .where(and(isNull(apiKey.revokedAt), sql`${apiKey.surfaces} ? 'mcp'`))
    .orderBy(apiKey.createdAt);
  return rows.map(publicShape);
}

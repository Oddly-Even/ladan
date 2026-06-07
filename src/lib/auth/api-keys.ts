/**
 * Service layer for `api_key` + `api_key_mcp_server`. An API key is a
 * first-class bearer credential operators mint from `/api-keys`. Each key
 * is either **global** (`scopeKind='all'` — accepted by any `api_key`-mode
 * MCP server) or **restricted** (`scopeKind='restricted'` — accepted only
 * by the MCP servers listed in `api_key_mcp_server`).
 *
 * Lookup is two-stage: `tokenLookupPrefix` (first 12 chars of cleartext)
 * is an indexed equality probe, then the surviving row's argon2 hash is
 * verified. Rows migrated from the legacy per-MCP scheme store an empty
 * prefix (we can't recover plaintext from argon2); resolution falls back
 * to scanning only the empty-prefix bucket when the indexed probe misses.
 *
 * `lastUsedAt` is touched fire-and-forget on every successful resolve,
 * debounced to ≥60s via a `WHERE last_used_at IS NULL OR last_used_at < now() - interval '1 minute'`
 * predicate so we don't write per-request on hot keys.
 */
import { and, desc, eq, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  apiKey,
  apiKeyCollection,
  apiKeyDataSource,
  apiKeyMcpServer,
  collection,
} from "@/lib/db/schema";
import { mintBearer, verifyBearer } from "@/lib/auth/bearer";
import type { Capability } from "@/lib/mcp/tools/capabilities";

export type ApiKeyRow = typeof apiKey.$inferSelect;

export type ApiKeyPublic = Omit<ApiKeyRow, "tokenHash" | "tokenLookupPrefix" | "capabilityScope">;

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
};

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
    return inserted;
  });

  return { ...publicShape(row), cleartext: bearer.cleartext };
}

export async function listApiKeys(): Promise<ApiKeyWithScope[]> {
  // Newest first — the list view re-sorts in memory, but a sane default keeps
  // the payload (and any non-list caller) ordered the way operators expect.
  const rows = await db.select().from(apiKey).orderBy(desc(apiKey.createdAt));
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
  return rows.map((r) => ({
    ...publicShape(r),
    scopeKind: r.scopeKind,
    mcpServerIds: byKey.get(r.id) ?? [],
    collectionIds: collByKey.get(r.id) ?? [],
    capabilities: r.capabilityScope ?? null,
  }));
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
  return {
    ...publicShape(row),
    scopeKind: row.scopeKind,
    mcpServerIds: joins.map((j) => j.mcpServerId),
    collectionIds: collJoins.map((j) => j.collectionId),
    capabilities: row.capabilityScope ?? null,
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
  },
): Promise<ApiKeyWithScope | null> {
  if (scope.scopeKind === "restricted" && scope.mcpServerIds.length === 0 && !scope.apiAccess) {
    throw new Error("key must have at least one access grant (MCP servers or API)");
  }
  if (scope.scopeKind === "restricted" && scope.mcpServerIds.length === 0) {
    throw new Error("restricted scope requires at least one mcpServerId");
  }
  return db.transaction(async (tx) => {
    const [updated] = await tx
      .update(apiKey)
      .set({
        scopeKind: scope.scopeKind,
        apiAccess: scope.apiAccess,
        // Only rewrite the capability column when the caller passed it.
        ...(scope.capabilities !== undefined ? { capabilityScope: scope.capabilities } : {}),
        // Only rewrite tool-exposure when the caller passed it.
        ...(scope.toolExposure !== undefined ? { toolExposure: scope.toolExposure } : {}),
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
    // Re-read both axes so the returned shape always reflects the persisted
    // state (whether or not this call rewrote them).
    const collRows = await tx
      .select({ collectionId: apiKeyCollection.collectionId })
      .from(apiKeyCollection)
      .where(eq(apiKeyCollection.apiKeyId, id));
    return {
      ...publicShape(updated),
      scopeKind: updated.scopeKind,
      mcpServerIds: scope.scopeKind === "restricted" ? scope.mcpServerIds : [],
      collectionIds: collRows.map((r) => r.collectionId),
      capabilities: updated.capabilityScope ?? null,
    };
  });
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
  return { ...publicShape(row), cleartext: bearer.cleartext };
}

export async function revokeApiKey(id: string): Promise<ApiKeyPublic | null> {
  const [row] = await db
    .update(apiKey)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKey.id, id), isNull(apiKey.revokedAt)))
    .returning();
  return row ? publicShape(row) : null;
}

export async function deleteApiKey(id: string): Promise<boolean> {
  const deleted = await db.delete(apiKey).where(eq(apiKey.id, id)).returning({ id: apiKey.id });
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
  const prefix = prefixOf(candidate);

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
    .where(or(eq(apiKey.tokenLookupPrefix, prefix), eq(apiKey.tokenLookupPrefix, "")));

  for (const row of rows) {
    if (row.revokedAt) continue;
    if (await verifyBearer(row.tokenHash, candidate)) {
      void touchLastUsed(row.id);
      return { apiKeyId: row.id, apiAccess: row.apiAccess, provisioning: row.provisioning };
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
  if (row.scopeKind === "all") return true;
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

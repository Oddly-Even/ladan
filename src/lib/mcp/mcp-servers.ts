/**
 * Service layer for `mcp_server` + `mcp_server_tool`. An MCP server is an
 * independently-addressable endpoint at `/mcp/{slug}` with its own bearer
 * token. Its tool list is dynamic: each `mcp_server_tool` row binds a
 * `toolKind` (the implementation) to a wire-format `toolName` (what the
 * MCP client sees in `tools/list`) and a `config` JSON blob whose shape is
 * validated per kind.
 *
 * Phase 1 ships one tool kind: `search_knowledge`. Its config is
 * `{ collectionId: <uuid> }`. Future kinds (e.g. `document_map_reduce`,
 * `mcp_proxy`) will register their own configs without schema changes.
 */
import { eq, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, mcpServer, mcpServerTool } from "@/lib/db/schema";
import { mintBearer, verifyBearer } from "@/lib/auth/bearer";
import { loadConfig } from "@/lib/config";

export type McpServerRow = typeof mcpServer.$inferSelect;
export type McpServerToolRow = typeof mcpServerTool.$inferSelect;

export type McpServerPublic = Omit<McpServerRow, "mcpTokenHash"> & {
  mcpEndpoint: string;
};

export type McpServerWithBearer = McpServerPublic & {
  mcpBearerToken: string;
};

export type CreateMcpServerInput = {
  slug: string;
  name: string;
};

export function mcpEndpointFor(slug: string): string {
  const base = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  return `${base}/mcp/${slug}`;
}

function publicShape(row: McpServerRow): McpServerPublic {
  const { mcpTokenHash: _drop, ...rest } = row;
  return { ...rest, mcpEndpoint: mcpEndpointFor(row.slug) };
}

export async function createMcpServer(input: CreateMcpServerInput): Promise<McpServerWithBearer> {
  const bearer = await mintBearer();
  const [row] = await db
    .insert(mcpServer)
    .values({
      slug: input.slug,
      name: input.name,
      mcpTokenHash: bearer.hash,
      mcpTokenPreview: bearer.preview,
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return {
    ...publicShape(row),
    mcpBearerToken: bearer.cleartext,
  };
}

export type CreateMcpServerFromTemplateInput = {
  slug: string;
  name: string;
  templateId: string;
  parameterValues: Record<string, unknown>;
};

/**
 * Create a template-backed MCP server. Parameter validation happens at the
 * action layer (which knows the template); this service just persists the
 * row and mints the bearer.
 */
export async function createMcpServerFromTemplate(
  input: CreateMcpServerFromTemplateInput,
): Promise<McpServerWithBearer> {
  const bearer = await mintBearer();
  const [row] = await db
    .insert(mcpServer)
    .values({
      slug: input.slug,
      name: input.name,
      mcpTokenHash: bearer.hash,
      mcpTokenPreview: bearer.preview,
      templateId: input.templateId,
      parameterValues: input.parameterValues,
    })
    .returning();
  if (!row) throw new Error("insert returned no row");
  return {
    ...publicShape(row),
    mcpBearerToken: bearer.cleartext,
  };
}

/**
 * Replace a template-backed server's parameter values. Caller is
 * responsible for validating against the template's schema. Invalidates the
 * materialize resolution cache so the next request sees the new values.
 */
export async function updateMcpServerParameters(
  slug: string,
  parameterValues: Record<string, unknown>,
): Promise<McpServerPublic | null> {
  const [updated] = await db
    .update(mcpServer)
    .set({ parameterValues })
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
};

export async function updateMcpServer(
  slug: string,
  input: UpdateMcpServerInput,
): Promise<McpServerPublic | null> {
  const patch: Partial<typeof mcpServer.$inferInsert> = {};
  if (input.name !== undefined) patch.name = input.name;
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
  const deleted = await db
    .delete(mcpServer)
    .where(eq(mcpServer.slug, slug))
    .returning({ id: mcpServer.id });
  return deleted[0]?.id ?? null;
}

/**
 * Rotate the bearer for an existing MCP server. Mints a fresh token,
 * overwrites `mcpTokenHash` + `mcpTokenPreview` atomically via
 * `UPDATE ... RETURNING *`, and returns the new plaintext bearer
 * (exactly once). Old bearer is rejected by `/mcp/{slug}` immediately —
 * the in-memory resolution cache keys off `mcpServer.id`, so the hash
 * change forces a re-verify on the next request.
 *
 * Returns null when no row matches `id`.
 */
export async function rotateMcpServerBearer(id: string): Promise<McpServerWithBearer | null> {
  const bearer = await mintBearer();
  const [row] = await db
    .update(mcpServer)
    .set({
      mcpTokenHash: bearer.hash,
      mcpTokenPreview: bearer.preview,
    })
    .where(eq(mcpServer.id, id))
    .returning();
  if (!row) return null;
  return {
    ...publicShape(row),
    mcpBearerToken: bearer.cleartext,
  };
}

/**
 * Bearer-auth resolution used by `src/proxy.ts`. Returns the server's id on
 * success or null on any failure (missing slug, bad token). Pure function —
 * unit-testable.
 */
export async function resolveMcpServerByBearer(
  slug: string,
  candidate: string,
): Promise<{ id: string } | null> {
  const [row] = await db
    .select({ id: mcpServer.id, mcpTokenHash: mcpServer.mcpTokenHash })
    .from(mcpServer)
    .where(eq(mcpServer.slug, slug))
    .limit(1);
  if (!row) return null;
  const ok = await verifyBearer(row.mcpTokenHash, candidate);
  return ok ? { id: row.id } : null;
}

/**
 * Slug-less bearer resolution used by the file-workbench REST endpoints
 * (`POST /api/files`, `GET /api/files/{fileId}`). Iterates all
 * `mcp_server` rows and argon2-verifies each — O(N) in number of MCP
 * servers, fine at single-tenant scale (typical N=1–5).
 *
 * Returns the server row when the bearer matches exactly one server.
 * Returns null on no match. Bearers are guaranteed-unique (random 32
 * bytes minted at server-create time), so multiple matches shouldn't
 * happen; we still take the first.
 */
export async function resolveMcpServerByBearerOnly(
  candidate: string,
): Promise<{ id: string; slug: string } | null> {
  const rows = await db
    .select({
      id: mcpServer.id,
      slug: mcpServer.slug,
      mcpTokenHash: mcpServer.mcpTokenHash,
    })
    .from(mcpServer);
  for (const row of rows) {
    if (await verifyBearer(row.mcpTokenHash, candidate)) {
      return { id: row.id, slug: row.slug };
    }
  }
  return null;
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
  if (input.toolKind === "search_knowledge") {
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
    if (existing.toolKind === "search_knowledge") {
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
}): Promise<string[]> {
  if (server.templateId) {
    const { getMcpTemplate } = await import("./templates/registry");
    await import("@/mcp-templates"); // side-effect: register built-ins
    const template = getMcpTemplate(server.templateId);
    if (!template) return [];
    try {
      const defs = template.materialize(server.parameterValues ?? {});
      return defs.map((d) => d.name ?? d.kind);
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
 * Find every MCP server that exposes the given Collection — i.e. has at
 * least one tool whose `config.collectionIds` array contains the id.
 * Returns unique servers with the matching tools attached. A server may
 * have *other* tools that target different collection sets; those are
 * intentionally not surfaced here (the Collection detail page only cares
 * about tools that point at it).
 *
 * The `mcp_server_tool.config` is a JSONB column; we use the `@>`
 * containment operator to test whether `config->'collectionIds'` contains
 * the given uuid string. Index-friendly under a `gin` index if we add one
 * later.
 */
export async function listMcpServersForCollection(
  collectionId: string,
): Promise<McpServerExposingCollection[]> {
  const rows = await db
    .select({
      id: mcpServer.id,
      slug: mcpServer.slug,
      name: mcpServer.name,
      mcpTokenPreview: mcpServer.mcpTokenPreview,
      templateId: mcpServer.templateId,
      parameterValues: mcpServer.parameterValues,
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

  const byServer = new Map<string, McpServerExposingCollection>();
  for (const r of rows) {
    let server = byServer.get(r.id);
    if (!server) {
      server = {
        id: r.id,
        slug: r.slug,
        name: r.name,
        mcpTokenPreview: r.mcpTokenPreview,
        templateId: r.templateId,
        parameterValues: r.parameterValues,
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

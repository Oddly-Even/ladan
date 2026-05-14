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
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mcpServer, mcpServerTool } from "@/lib/db/schema";
import { mintBearer, verifyBearer } from "@/lib/auth/bearer";
import { loadConfig } from "@/lib/config";

export type McpServerRow = typeof mcpServer.$inferSelect;
export type McpServerToolRow = typeof mcpServerTool.$inferSelect;

export type McpServerPublic = Omit<McpServerRow, "mcpTokenHash">;

export type McpServerWithBearer = McpServerPublic & {
  mcpBearerToken: string;
  mcpEndpoint: string;
};

export type CreateMcpServerInput = {
  slug: string;
  name: string;
};

function publicShape(row: McpServerRow): McpServerPublic {
  const { mcpTokenHash: _drop, ...rest } = row;
  return rest;
}

function mcpEndpointFor(slug: string): string {
  const base = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  return `${base}/mcp/${slug}`;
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
    mcpEndpoint: mcpEndpointFor(row.slug),
  };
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
    const [row] = await db
      .select()
      .from(mcpServerTool)
      .where(eq(mcpServerTool.id, id))
      .limit(1);
    return row ?? null;
  }
  const [updated] = await db
    .update(mcpServerTool)
    .set(patch)
    .where(eq(mcpServerTool.id, id))
    .returning();
  return updated ?? null;
}

export async function listToolsForMcpServer(mcpServerId: string): Promise<McpServerToolRow[]> {
  return db
    .select()
    .from(mcpServerTool)
    .where(eq(mcpServerTool.mcpServerId, mcpServerId));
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
 * least one tool whose `config.collectionId` matches. Returns unique servers
 * with the matching tools attached. A server may have *other* tools that
 * target different collections; those are intentionally not surfaced here
 * (the Collection detail page only cares about tools that point at it).
 *
 * The `mcp_server_tool.config` is a JSONB column; we use the `->>` operator
 * to extract the `collectionId` field as text and compare against the uuid.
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
      createdAt: mcpServer.createdAt,
      toolId: mcpServerTool.id,
      toolKind: mcpServerTool.toolKind,
      toolName: mcpServerTool.toolName,
      toolDescription: mcpServerTool.description,
      toolConfig: mcpServerTool.config,
    })
    .from(mcpServerTool)
    .innerJoin(mcpServer, eq(mcpServer.id, mcpServerTool.mcpServerId))
    .where(sql`${mcpServerTool.config}->>'collectionId' = ${collectionId}`)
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

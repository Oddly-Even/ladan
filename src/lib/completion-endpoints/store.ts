/**
 * Service layer for `completion_endpoint` rows + their attached MCP servers.
 * Mirrors `src/lib/providers/completion-models.ts` / `src/lib/mcp/mcp-servers.ts`.
 *
 * A completion endpoint is the public inference surface: a completion model +
 * one or more attached MCP servers (read-only at runtime). The Turnstile secret
 * is encrypted at rest (`encryptString`), exactly like provider API keys; the
 * public shape never returns the ciphertext — only the last-4 preview.
 */
import { asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { completionEndpoint, completionEndpointServer, mcpServer } from "@/lib/db/schema";
import { decryptString, encryptString, preview } from "@/lib/crypto/encryption";
import {
  getActiveConfigRegistry,
  type RegistryCompletionEndpoint,
} from "@/lib/config-engine/active-registry";

export type CompletionEndpointRow = typeof completionEndpoint.$inferSelect;

/**
 * Overlay the active document's config fields onto the anchor row. The row
 * supplies identity (id, slug), the encrypted Turnstile secret, and timestamps;
 * every operator-set config field comes from the registry. A field the document
 * leaves unset falls back to the row's value (the projected default).
 */
function overlayEndpoint(
  dbRow: CompletionEndpointRow,
  entry: RegistryCompletionEndpoint,
): CompletionEndpointRow {
  return {
    ...dbRow,
    name: entry.name,
    description: entry.description ?? dbRow.description,
    completionModelId: entry.completionModelId,
    enabled: entry.enabled ?? dbRow.enabled,
    sessionTtlSeconds: entry.sessionTtlSeconds ?? dbRow.sessionTtlSeconds,
    rateLimitPerIp: entry.rateLimitPerIp ?? dbRow.rateLimitPerIp,
    rateLimitWindowSeconds: entry.rateLimitWindowSeconds ?? dbRow.rateLimitWindowSeconds,
    chatMaxPerSession: entry.chatMaxPerSession ?? dbRow.chatMaxPerSession,
    turnstileSitekey: entry.turnstileSitekey ?? dbRow.turnstileSitekey,
    turnstileExpectedHostname: entry.turnstileExpectedHostname ?? dbRow.turnstileExpectedHostname,
  };
}

/** Operator/UI-facing shape — ciphertext stripped, attached server ids attached. */
export type CompletionEndpointPublic = Omit<CompletionEndpointRow, "turnstileSecretEncrypted"> & {
  serverIds: string[];
};

export type CompletionEndpointInput = {
  slug: string;
  name: string;
  description?: string;
  completionModelId: string;
  serverIds: string[];
  enabled?: boolean;
  sessionTtlSeconds?: number;
  rateLimitPerIp?: number;
  rateLimitWindowSeconds?: number;
  chatMaxPerSession?: number;
  turnstileSitekey?: string | null;
  /** Plaintext; encrypted before write. `null` clears it, `undefined` leaves it. */
  turnstileSecret?: string | null;
  turnstileExpectedHostname?: string | null;
};

function toPublic(row: CompletionEndpointRow, serverIds: string[]): CompletionEndpointPublic {
  const { turnstileSecretEncrypted: _drop, ...rest } = row;
  return { ...rest, serverIds };
}

async function serverIdsByEndpoint(endpointIds: string[]): Promise<Map<string, string[]>> {
  const byEndpoint = new Map<string, string[]>();
  if (endpointIds.length === 0) return byEndpoint;
  const rows = await db
    .select()
    .from(completionEndpointServer)
    .where(inArray(completionEndpointServer.endpointId, endpointIds))
    .orderBy(asc(completionEndpointServer.position));
  for (const r of rows) {
    const list = byEndpoint.get(r.endpointId) ?? [];
    list.push(r.mcpServerId);
    byEndpoint.set(r.endpointId, list);
  }
  return byEndpoint;
}

export async function listCompletionEndpoints(): Promise<CompletionEndpointPublic[]> {
  const registry = await getActiveConfigRegistry();
  const rows = await db.select().from(completionEndpoint).orderBy(asc(completionEndpoint.name));
  if (!registry.activeVersion) {
    const servers = await serverIdsByEndpoint(rows.map((r) => r.id));
    return rows.map((r) => toPublic(r, servers.get(r.id) ?? []));
  }
  const rowBySlug = new Map(rows.map((r) => [r.slug, r]));
  const out: CompletionEndpointPublic[] = [];
  for (const entry of registry.completionEndpoints.all) {
    const row = rowBySlug.get(entry.slug);
    if (row) out.push(toPublic(overlayEndpoint(row, entry), entry.serverIds));
  }
  out.sort((a, b) => a.name.localeCompare(b.name));
  return out;
}

async function publicFromRow(row: CompletionEndpointRow): Promise<CompletionEndpointPublic> {
  const registry = await getActiveConfigRegistry();
  const entry = registry.activeVersion
    ? registry.completionEndpoints.bySlug.get(row.slug)
    : undefined;
  if (entry) return toPublic(overlayEndpoint(row, entry), entry.serverIds);
  const servers = await serverIdsByEndpoint([row.id]);
  return toPublic(row, servers.get(row.id) ?? []);
}

export async function loadCompletionEndpoint(id: string): Promise<CompletionEndpointPublic | null> {
  const [row] = await db
    .select()
    .from(completionEndpoint)
    .where(eq(completionEndpoint.id, id))
    .limit(1);
  return row ? publicFromRow(row) : null;
}

export async function loadCompletionEndpointBySlug(
  slug: string,
): Promise<CompletionEndpointPublic | null> {
  const [row] = await db
    .select()
    .from(completionEndpoint)
    .where(eq(completionEndpoint.slug, slug))
    .limit(1);
  return row ? publicFromRow(row) : null;
}

/**
 * Internal resolution for the runtime routes: the full row (incl. the decrypted
 * Turnstile secret) plus the attached server ids. Never hand this to a client.
 */
export type ResolvedCompletionEndpoint = {
  row: CompletionEndpointRow;
  serverIds: string[];
  /** Attached MCP server slugs, in `position` order — what the chat runner connects by. */
  serverSlugs: string[];
  turnstileSecret: string | null;
};

async function resolveRow(row: CompletionEndpointRow): Promise<ResolvedCompletionEndpoint> {
  const turnstileSecret = row.turnstileSecretEncrypted
    ? decryptString(row.turnstileSecretEncrypted)
    : null;

  // Registry-first: the active document owns the endpoint's config + attached
  // servers; the row supplies only the id anchor + the encrypted secret.
  const registry = await getActiveConfigRegistry();
  const entry = registry.activeVersion
    ? registry.completionEndpoints.bySlug.get(row.slug)
    : undefined;
  if (entry) {
    return {
      row: overlayEndpoint(row, entry),
      serverIds: entry.serverIds,
      serverSlugs: entry.serverIds
        .map((id) => registry.mcpServers.byId.get(id)?.slug)
        .filter((s): s is string => Boolean(s)),
      turnstileSecret,
    };
  }

  // Fallback (no active version, or endpoint not in the document): read the
  // attached servers from the join table.
  const servers = await serverIdsByEndpoint([row.id]);
  const ids = servers.get(row.id) ?? [];
  const slugRows = ids.length
    ? await db
        .select({ id: mcpServer.id, slug: mcpServer.slug })
        .from(mcpServer)
        .where(inArray(mcpServer.id, ids))
    : [];
  const slugById = new Map(slugRows.map((r) => [r.id, r.slug]));
  return {
    row,
    serverIds: ids,
    serverSlugs: ids.map((id) => slugById.get(id)).filter((s): s is string => Boolean(s)),
    turnstileSecret,
  };
}

export async function resolveCompletionEndpointBySlug(
  slug: string,
): Promise<ResolvedCompletionEndpoint | null> {
  const [row] = await db
    .select()
    .from(completionEndpoint)
    .where(eq(completionEndpoint.slug, slug))
    .limit(1);
  return row ? resolveRow(row) : null;
}

export async function resolveCompletionEndpointById(
  id: string,
): Promise<ResolvedCompletionEndpoint | null> {
  const [row] = await db
    .select()
    .from(completionEndpoint)
    .where(eq(completionEndpoint.id, id))
    .limit(1);
  return row ? resolveRow(row) : null;
}

async function writeServers(
  tx: Parameters<Parameters<typeof db.transaction>[0]>[0],
  endpointId: string,
  serverIds: string[],
): Promise<void> {
  await tx
    .delete(completionEndpointServer)
    .where(eq(completionEndpointServer.endpointId, endpointId));
  if (serverIds.length > 0) {
    await tx
      .insert(completionEndpointServer)
      .values(serverIds.map((mcpServerId, position) => ({ endpointId, mcpServerId, position })));
  }
}

export async function createCompletionEndpoint(
  input: CompletionEndpointInput,
): Promise<CompletionEndpointPublic> {
  const row = await db.transaction(async (tx) => {
    const [created] = await tx
      .insert(completionEndpoint)
      .values({
        slug: input.slug,
        name: input.name,
        description: input.description ?? "",
        completionModelId: input.completionModelId,
        enabled: input.enabled ?? true,
        sessionTtlSeconds: input.sessionTtlSeconds,
        rateLimitPerIp: input.rateLimitPerIp,
        rateLimitWindowSeconds: input.rateLimitWindowSeconds,
        chatMaxPerSession: input.chatMaxPerSession,
        turnstileSitekey: input.turnstileSitekey ?? null,
        turnstileSecretEncrypted: input.turnstileSecret
          ? encryptString(input.turnstileSecret)
          : null,
        turnstileSecretPreview: input.turnstileSecret ? preview(input.turnstileSecret) : null,
        turnstileExpectedHostname: input.turnstileExpectedHostname ?? null,
      })
      .returning();
    if (!created) throw new Error("insert returned no row");
    await writeServers(tx, created.id, input.serverIds);
    return created;
  });
  return publicFromRow(row);
}

export type UpdateCompletionEndpointInput = Partial<Omit<CompletionEndpointInput, "slug">>;

export async function updateCompletionEndpointBySlug(
  slug: string,
  input: UpdateCompletionEndpointInput,
): Promise<CompletionEndpointPublic | null> {
  const patch: Partial<typeof completionEndpoint.$inferInsert> = { updatedAt: new Date() };
  if (input.name !== undefined) patch.name = input.name;
  if (input.description !== undefined) patch.description = input.description;
  if (input.completionModelId !== undefined) patch.completionModelId = input.completionModelId;
  if (input.enabled !== undefined) patch.enabled = input.enabled;
  if (input.sessionTtlSeconds !== undefined) patch.sessionTtlSeconds = input.sessionTtlSeconds;
  if (input.rateLimitPerIp !== undefined) patch.rateLimitPerIp = input.rateLimitPerIp;
  if (input.rateLimitWindowSeconds !== undefined)
    patch.rateLimitWindowSeconds = input.rateLimitWindowSeconds;
  if (input.chatMaxPerSession !== undefined) patch.chatMaxPerSession = input.chatMaxPerSession;
  if (input.turnstileSitekey !== undefined) patch.turnstileSitekey = input.turnstileSitekey;
  if (input.turnstileExpectedHostname !== undefined)
    patch.turnstileExpectedHostname = input.turnstileExpectedHostname;
  if (input.turnstileSecret !== undefined) {
    patch.turnstileSecretEncrypted = input.turnstileSecret
      ? encryptString(input.turnstileSecret)
      : null;
    patch.turnstileSecretPreview = input.turnstileSecret ? preview(input.turnstileSecret) : null;
  }

  const row = await db.transaction(async (tx) => {
    const [updated] = await tx
      .update(completionEndpoint)
      .set(patch)
      .where(eq(completionEndpoint.slug, slug))
      .returning();
    if (!updated) return null;
    if (input.serverIds !== undefined) await writeServers(tx, updated.id, input.serverIds);
    return updated;
  });
  return row ? publicFromRow(row) : null;
}

export async function deleteCompletionEndpointBySlug(
  slug: string,
): Promise<{ found: boolean; id: string | null }> {
  const [row] = await db
    .delete(completionEndpoint)
    .where(eq(completionEndpoint.slug, slug))
    .returning({ id: completionEndpoint.id });
  return { found: !!row, id: row?.id ?? null };
}

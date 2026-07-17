/**
 * Service layer for `completion_endpoint` rows + the chat-surface grant each
 * one owns. Mirrors `src/lib/providers/completion-models.ts`.
 *
 * A completion endpoint is the public inference surface: a completion model +
 * a **grant** whose collection/capability ceiling scopes the knowledge the
 * chat reaches — the same access object every other consumer uses. The grant
 * carries the exclusive `chat` surface: its bearer is minted and discarded
 * (every wire gate rejects it), so the grant is pure scope. Create/update/
 * delete here keep the grant in lockstep with the endpoint.
 *
 * Turnstile is deployment-wide env config (TURNSTILE_SITE_KEY /
 * TURNSTILE_SECRET_KEY); the row only opts in, and opting in requires the env
 * to be set.
 */
import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { apiKey, completionEndpoint } from "@/lib/db/schema";
import { invalidateApiKey } from "@/lib/auth/api-key-auth-cache";
import { turnstileConfig } from "./turnstile";
import {
  createApiKey,
  deleteApiKey,
  loadApiKeyWithScope,
  setApiKeyGrouping,
  setApiKeyScope,
  updateApiKey,
} from "@/lib/auth/api-keys";
import { isExplicitOnlyCapability, type Capability } from "@/lib/mcp/tools/capabilities";

export type CompletionEndpointRow = typeof completionEndpoint.$inferSelect;

/** The grant scope the endpoint's chat consumes, surfaced for the operator form. */
export type CompletionEndpointScope = {
  /** Collection ceiling. `[]` ⇒ unrestricted (all collections). */
  collectionIds: string[];
  /** Capability ceiling. `null` ⇒ all retrieval capabilities. */
  capabilities: Capability[] | null;
};

/** Operator/UI-facing shape — the row with the grant's scope attached. */
export type CompletionEndpointPublic = CompletionEndpointRow & CompletionEndpointScope;

export type CompletionEndpointInput = {
  slug: string;
  name: string;
  description?: string;
  completionModelId: string;
  /**
   * Synthesis model for the surface's gated tools (qa / summarize /
   * deep_retrieve / overview / deep_research). Omit/null ⇒ same as
   * `completionModelId`.
   */
  toolCompletionModelId?: string | null;
  /** Transcription model for the surface's audio tools. Omit/null ⇒ deployment default. */
  transcriptionModelId?: string | null;
  /** Collection ceiling for the chat's knowledge. Omit/empty ⇒ all collections. */
  collections?: string[];
  /** Capability ceiling (retrieval bundles). Omit ⇒ all retrieval capabilities. */
  capabilities?: Capability[];
  enabled?: boolean;
  sessionTtlSeconds?: number;
  rateLimitPerIp?: number;
  rateLimitWindowSeconds?: number;
  chatMaxPerSession?: number;
  /** Requires TURNSTILE_SITE_KEY / TURNSTILE_SECRET_KEY to be set when true. */
  turnstileEnabled?: boolean;
};

/**
 * A public chat must never carry a privileged control plane — reject
 * explicit-only capabilities before they reach the grant.
 */
function assertChatCapabilities(capabilities: Capability[] | undefined): void {
  const explicit = (capabilities ?? []).filter(isExplicitOnlyCapability);
  if (explicit.length > 0) {
    throw new Error(
      `a completion endpoint cannot carry privileged capabilit(ies): ${explicit.join(", ")}`,
    );
  }
}

/** Turnstile can only be required when the deployment carries the widget keys. */
function assertTurnstileAvailable(turnstileEnabled: boolean | undefined): void {
  if (turnstileEnabled && !turnstileConfig()) {
    throw new Error(
      "Turnstile is not configured on this deployment (set TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY)",
    );
  }
}

function toPublic(row: CompletionEndpointRow, scope: CompletionEndpointScope) {
  return { ...row, ...scope };
}

async function grantScope(grantId: string): Promise<CompletionEndpointScope> {
  const grant = await loadApiKeyWithScope(grantId);
  return {
    collectionIds: grant?.collectionIds ?? [],
    capabilities: grant?.capabilities ?? null,
  };
}

async function publicFromRow(row: CompletionEndpointRow): Promise<CompletionEndpointPublic> {
  return toPublic(row, await grantScope(row.grantId));
}

export async function listCompletionEndpoints(): Promise<CompletionEndpointPublic[]> {
  const rows = await db.select().from(completionEndpoint).orderBy(asc(completionEndpoint.name));
  return Promise.all(rows.map(publicFromRow));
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
 * Internal resolution for the runtime routes: the full row plus the owning
 * grant id. Never hand this to a client.
 */
export type ResolvedCompletionEndpoint = {
  row: CompletionEndpointRow;
  /** The chat-surface grant whose ceiling the chat runner enforces. */
  grantId: string;
};

function resolveRow(row: CompletionEndpointRow): ResolvedCompletionEndpoint {
  return { row, grantId: row.grantId };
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

/** The endpoint a grant backs, if any (grant → endpoint is 1:1 by design). */
export async function findCompletionEndpointByGrantId(
  grantId: string,
): Promise<CompletionEndpointRow | null> {
  const [row] = await db
    .select()
    .from(completionEndpoint)
    .where(eq(completionEndpoint.grantId, grantId))
    .limit(1);
  return row ?? null;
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

export async function createCompletionEndpoint(
  input: CompletionEndpointInput,
): Promise<CompletionEndpointPublic> {
  assertChatCapabilities(input.capabilities);
  assertTurnstileAvailable(input.turnstileEnabled);
  // Mint the endpoint's chat grant first (the service owns its own
  // transaction), then the row; compensate by deleting the grant if the
  // endpoint insert fails so no orphan scope lingers. The minted bearer is
  // deliberately discarded — the `chat` surface is rejected on every wire.
  const grant = await createApiKey({
    name: `Chat endpoint — ${input.name}`,
    surfaces: ["chat"],
    collectionIds: input.collections,
    capabilities: input.capabilities,
    origin: "completion-endpoint",
    groupLabel: input.name,
  });
  try {
    const [created] = await db
      .insert(completionEndpoint)
      .values({
        slug: input.slug,
        name: input.name,
        description: input.description ?? "",
        completionModelId: input.completionModelId,
        toolCompletionModelId: input.toolCompletionModelId ?? null,
        transcriptionModelId: input.transcriptionModelId ?? null,
        grantId: grant.id,
        enabled: input.enabled ?? true,
        sessionTtlSeconds: input.sessionTtlSeconds,
        rateLimitPerIp: input.rateLimitPerIp,
        rateLimitWindowSeconds: input.rateLimitWindowSeconds,
        chatMaxPerSession: input.chatMaxPerSession,
        turnstileEnabled: input.turnstileEnabled ?? false,
      })
      .returning();
    if (!created) throw new Error("insert returned no row");
    return publicFromRow(created);
  } catch (err) {
    await deleteApiKey(grant.id).catch(() => {});
    throw err;
  }
}

export type UpdateCompletionEndpointInput = Partial<Omit<CompletionEndpointInput, "slug">>;

export async function updateCompletionEndpointBySlug(
  slug: string,
  input: UpdateCompletionEndpointInput,
): Promise<CompletionEndpointPublic | null> {
  assertChatCapabilities(input.capabilities);
  assertTurnstileAvailable(input.turnstileEnabled);
  const patch: Partial<typeof completionEndpoint.$inferInsert> = { updatedAt: new Date() };
  if (input.name !== undefined) patch.name = input.name;
  if (input.description !== undefined) patch.description = input.description;
  if (input.completionModelId !== undefined) patch.completionModelId = input.completionModelId;
  // `null` clears (back to the chat model / deployment default); omit leaves untouched.
  if (input.toolCompletionModelId !== undefined)
    patch.toolCompletionModelId = input.toolCompletionModelId;
  if (input.transcriptionModelId !== undefined)
    patch.transcriptionModelId = input.transcriptionModelId;
  if (input.enabled !== undefined) patch.enabled = input.enabled;
  if (input.sessionTtlSeconds !== undefined) patch.sessionTtlSeconds = input.sessionTtlSeconds;
  if (input.rateLimitPerIp !== undefined) patch.rateLimitPerIp = input.rateLimitPerIp;
  if (input.rateLimitWindowSeconds !== undefined)
    patch.rateLimitWindowSeconds = input.rateLimitWindowSeconds;
  if (input.chatMaxPerSession !== undefined) patch.chatMaxPerSession = input.chatMaxPerSession;
  if (input.turnstileEnabled !== undefined) patch.turnstileEnabled = input.turnstileEnabled;

  const [updated] = await db
    .update(completionEndpoint)
    .set(patch)
    .where(eq(completionEndpoint.slug, slug))
    .returning();
  if (!updated) return null;

  // Keep the owning grant in lockstep: rename follows the endpoint name; the
  // scope axes are a full replace when the caller passed either of them.
  if (input.name !== undefined) {
    await updateApiKey(updated.grantId, { name: `Chat endpoint — ${input.name}` });
    await setApiKeyGrouping(updated.grantId, { groupLabel: input.name });
  }
  if (input.collections !== undefined || input.capabilities !== undefined) {
    await setApiKeyScope(updated.grantId, {
      collectionIds: input.collections ?? [],
      capabilities: input.capabilities ?? null,
    });
  }
  return publicFromRow(updated);
}

export async function deleteCompletionEndpointBySlug(
  slug: string,
): Promise<{ found: boolean; id: string | null }> {
  const deleted = await db.transaction(async (tx) => {
    const [row] = await tx
      .delete(completionEndpoint)
      .where(eq(completionEndpoint.slug, slug))
      .returning({ id: completionEndpoint.id, grantId: completionEndpoint.grantId });
    if (!row) return null;
    const grantRows = await tx
      .delete(apiKey)
      .where(eq(apiKey.id, row.grantId))
      .returning({ id: apiKey.id });
    if (grantRows.length !== 1) throw new Error(`api_key ${row.grantId} not found`);
    return row;
  });
  // Invalidate only after commit so no concurrent lookup can repopulate a
  // credential that the transaction is about to remove.
  if (deleted) invalidateApiKey(deleted.grantId);
  return { found: deleted !== null, id: deleted?.id ?? null };
}

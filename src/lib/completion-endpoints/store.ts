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
 * The Turnstile secret is encrypted at rest (`encryptString`), exactly like
 * provider API keys; the public shape never returns the ciphertext — only the
 * last-4 preview.
 */
import { asc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { completionEndpoint } from "@/lib/db/schema";
import { decryptString, encryptString, preview } from "@/lib/crypto/encryption";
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

/** Operator/UI-facing shape — ciphertext stripped, the grant's scope attached. */
export type CompletionEndpointPublic = Omit<CompletionEndpointRow, "turnstileSecretEncrypted"> &
  CompletionEndpointScope;

export type CompletionEndpointInput = {
  slug: string;
  name: string;
  description?: string;
  completionModelId: string;
  /** Collection ceiling for the chat's knowledge. Omit/empty ⇒ all collections. */
  collections?: string[];
  /** Capability ceiling (retrieval bundles). Omit ⇒ all retrieval capabilities. */
  capabilities?: Capability[];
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

function toPublic(row: CompletionEndpointRow, scope: CompletionEndpointScope) {
  const { turnstileSecretEncrypted: _drop, ...rest } = row;
  return { ...rest, ...scope };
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
 * Internal resolution for the runtime routes: the full row (incl. the decrypted
 * Turnstile secret) plus the owning grant id. Never hand this to a client.
 */
export type ResolvedCompletionEndpoint = {
  row: CompletionEndpointRow;
  /** The chat-surface grant whose ceiling the chat runner enforces. */
  grantId: string;
  turnstileSecret: string | null;
};

function resolveRow(row: CompletionEndpointRow): ResolvedCompletionEndpoint {
  return {
    row,
    grantId: row.grantId,
    turnstileSecret: row.turnstileSecretEncrypted
      ? decryptString(row.turnstileSecretEncrypted)
      : null,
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

export async function createCompletionEndpoint(
  input: CompletionEndpointInput,
): Promise<CompletionEndpointPublic> {
  assertChatCapabilities(input.capabilities);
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
        grantId: grant.id,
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
  const [row] = await db
    .delete(completionEndpoint)
    .where(eq(completionEndpoint.slug, slug))
    .returning({ id: completionEndpoint.id, grantId: completionEndpoint.grantId });
  // The endpoint owns its grant — delete it with the row (FK is `restrict`,
  // so the order is endpoint first, then the now-unreferenced grant).
  if (row) await deleteApiKey(row.grantId).catch(() => {});
  return { found: !!row, id: row?.id ?? null };
}

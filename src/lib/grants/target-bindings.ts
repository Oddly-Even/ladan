/**
 * Service layer for `grant_target_binding` — the record that a grant (`api_key`)
 * is provisioned to an integration target (an OpenWebUI model today). One grant
 * binds at most one target (`unique(apiKeyId)`), so `findBindingForGrant` doubles
 * as the "is this grant already provisioned elsewhere?" guardrail check.
 *
 * `listBindingsForConnection` backs both the provision-time collision guard and
 * the teardown ref-count: a tool-server entry on a connection is shared (so must
 * not be overwritten on provision, nor removed on unprovision) when another
 * binding on that connection lists its URL.
 */
import { eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  grantTargetBinding,
  type GrantProvisionSnapshot,
  type GrantTargetMeta,
} from "@/lib/db/schema";

export type GrantTargetType = "openwebui" | "eneo";

export type GrantTargetBinding = typeof grantTargetBinding.$inferSelect;

export type RecordBindingInput = {
  apiKeyId: string;
  targetType: GrantTargetType;
  connectionId: string;
  targetRef: string;
  toolServerUrls: string[];
  /** True when Ladan created the target model (so teardown may delete it). */
  modelCreated: boolean;
  /** Vendor-specific provisioning state (Eneo space/assistant/server ids). Null for OpenWebUI. */
  targetMeta?: GrantTargetMeta | null;
  /** Fingerprint of the grant-derived inputs pushed (for drift detection). */
  provisionedFingerprint?: string | null;
  /** The structured canonical the fingerprint hashes (for the drift "what changed" diff). */
  provisionedSnapshot?: GrantProvisionSnapshot | null;
};

/** Upsert the binding for a grant (1:1) — re-provisioning the same grant replaces it. */
export async function recordBinding(input: RecordBindingInput): Promise<GrantTargetBinding> {
  const [row] = await db
    .insert(grantTargetBinding)
    .values({
      ...input,
      targetMeta: input.targetMeta ?? null,
      provisionedFingerprint: input.provisionedFingerprint ?? null,
      provisionedSnapshot: input.provisionedSnapshot ?? null,
    })
    .onConflictDoUpdate({
      target: grantTargetBinding.apiKeyId,
      set: {
        targetType: input.targetType,
        connectionId: input.connectionId,
        targetRef: input.targetRef,
        toolServerUrls: input.toolServerUrls,
        modelCreated: input.modelCreated,
        targetMeta: input.targetMeta ?? null,
        provisionedFingerprint: input.provisionedFingerprint ?? null,
        provisionedSnapshot: input.provisionedSnapshot ?? null,
      },
    })
    .returning();
  if (!row) throw new Error("grant_target_binding upsert returned no row");
  return row;
}

/** Distinct integration connections currently hosting at least one provisioned grant. */
export async function countBoundConnections(): Promise<number> {
  const rows = await db
    .selectDistinct({ connectionId: grantTargetBinding.connectionId })
    .from(grantTargetBinding);
  return rows.length;
}

/** The bindings for a set of grants (those that are provisioned). One query. */
export async function findBindingsForGrants(apiKeyIds: string[]): Promise<GrantTargetBinding[]> {
  if (apiKeyIds.length === 0) return [];
  return db
    .select()
    .from(grantTargetBinding)
    .where(inArray(grantTargetBinding.apiKeyId, apiKeyIds));
}

/** The grant's current binding, or null when it is not provisioned anywhere. */
export async function findBindingForGrant(apiKeyId: string): Promise<GrantTargetBinding | null> {
  const [row] = await db
    .select()
    .from(grantTargetBinding)
    .where(eq(grantTargetBinding.apiKeyId, apiKeyId))
    .limit(1);
  return row ?? null;
}

/**
 * All bindings on a connection (for display / connection-level teardown). Returned
 * as a list even though a grant binds one target, because a connection hosts many.
 */
export async function listBindingsForConnection(
  connectionId: string,
): Promise<GrantTargetBinding[]> {
  return db
    .select()
    .from(grantTargetBinding)
    .where(eq(grantTargetBinding.connectionId, connectionId));
}

/** Remove the grant's binding. No-op when absent. */
export async function deleteBinding(apiKeyId: string): Promise<void> {
  await db.delete(grantTargetBinding).where(eq(grantTargetBinding.apiKeyId, apiKeyId));
}

/**
 * The set of tool-server URLs that bindings OTHER than `exceptApiKeyId` reference
 * on this connection — the URLs that must not be overwritten (provision) or
 * removed (unprovision) because another provisioned grant still depends on them.
 */
export async function sharedToolServerUrls(
  connectionId: string,
  exceptApiKeyId: string,
): Promise<Set<string>> {
  const bindings = await listBindingsForConnection(connectionId);
  const urls = new Set<string>();
  for (const b of bindings) {
    if (b.apiKeyId === exceptApiKeyId) continue;
    for (const u of b.toolServerUrls) urls.add(u);
  }
  return urls;
}

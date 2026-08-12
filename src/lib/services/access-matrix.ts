/**
 * The access matrix's read model: effective REACH, not collection membership.
 *
 * "Which spaces is this grant's ceiling attached to" was only the first of the
 * axes that decide what a caller actually gets. A row here carries every
 * narrowing the request path applies — the content-tag slice, the capability
 * ceiling, the ABAC bindings and what an unmapped user gets — plus how the
 * caller authenticates and whether the channel is even serving. Without those
 * the grid answers a question nobody asked: a tick meant "attached", while the
 * caller might reach none of it.
 *
 * Revoked and out-of-sync channels are INCLUDED. A matrix that silently drops
 * them cannot answer "who can reach what" either — a revoked channel is the
 * answer "nobody, any more", and that is materially different from absence.
 *
 * Source: src/lib/auth/api-keys.ts (the axes), src/lib/chain/delivery-status.ts
 * (the derived state), docs/access-model.md.
 */
import { listApiKeys, type ApiKeyWithScope } from "@/lib/auth/api-keys";
import { resolveDeliveryStatuses, type GrantDeliveryState } from "@/lib/chain/delivery-status";
import { listCollections } from "@/lib/providers/collections";
import { findChannelsForGrants } from "@/lib/runtime/resolve";
import { mapServicesByGrantIds, type ServiceRef } from "./relations";

export type AccessMatrixSpace = {
  id: string;
  slug: string;
  name: string;
  externallyManaged: boolean;
};

export type AccessMatrixRow = {
  apiKeyId: string;
  /** The service that owns this channel, when any. Standalone grants have none. */
  service: ServiceRef | null;
  /** Display label: the service's name for a channel, the grant's own otherwise. */
  label: string;
  /** How the caller authenticates. Null on a standalone grant (no channel). */
  credentialMode: "api_key" | "enterprise_oauth" | "none" | null;
  /** Revoked beats every other state — the channel serves nothing. */
  revoked: boolean;
  /** Derived delivery state; null when revoked (nothing to be in sync with). */
  deliveryState: GrantDeliveryState | null;
  /** null ⇒ every space, now and future. `[]` ⇒ nothing at all. */
  collectionIds: string[] | null;
  /** Content-tag slice. Non-empty ⇒ reach is collections ∩ slice, never the whole space. */
  knowledgeTags: string[] | null;
  /** null ⇒ every implicit bundle. */
  capabilities: string[] | null;
  /** ABAC is active — verified end-users see a NARROWED subset of the ticked spaces. */
  abacBindings: number;
  /** What a verified user matching no binding gets. */
  unmappedUserAccess: "none" | "ceiling";
};

export type AccessMatrix = {
  spaces: AccessMatrixSpace[];
  rows: AccessMatrixRow[];
  /** True when drift was computed; false ⇒ `outOfSync` is unknown for this run. */
  driftChecked: boolean;
};

function rowFor(
  grant: ApiKeyWithScope,
  service: ServiceRef | null,
  credentialMode: AccessMatrixRow["credentialMode"],
  deliveryState: GrantDeliveryState | null,
): AccessMatrixRow {
  const revoked = grant.revokedAt !== null;
  return {
    apiKeyId: grant.id,
    service,
    label: service?.name ?? grant.name,
    credentialMode,
    revoked,
    deliveryState: revoked ? null : deliveryState,
    collectionIds: grant.collectionIds,
    knowledgeTags: grant.knowledgeTags,
    capabilities: grant.capabilities,
    abacBindings: grant.bindings.length,
    unmappedUserAccess: grant.unmappedUserAccess,
  };
}

/**
 * Every grant that can reach knowledge, with the axes that narrow it. Sorted
 * service channels first (the operator's mental model), then standalone grants,
 * then revoked ones last — they are evidence, not live access.
 */
export async function loadAccessMatrix(): Promise<AccessMatrix> {
  const [grants, collections] = await Promise.all([listApiKeys(), listCollections()]);
  const [serviceByGrant, channelByGrant, delivery] = await Promise.all([
    mapServicesByGrantIds(grants.map((g) => g.id)),
    findChannelsForGrants(grants.map((g) => g.id)),
    resolveDeliveryStatuses(grants),
  ]);
  const stateByGrant = new Map(delivery.statuses.map((s) => [s.apiKeyId, s.state]));

  const rows = grants
    .map((grant) =>
      rowFor(
        grant,
        serviceByGrant.get(grant.id) ?? null,
        channelByGrant.get(grant.id)?.credentialMode ?? null,
        stateByGrant.get(grant.id) ?? null,
      ),
    )
    .sort((a, b) => {
      if (a.revoked !== b.revoked) return a.revoked ? 1 : -1;
      if ((a.service === null) !== (b.service === null)) return a.service === null ? 1 : -1;
      return a.label.localeCompare(b.label, "sv");
    });

  return {
    // Externally managed spaces stay in — a service can reach one, and hiding
    // it would make the row's reach look narrower than it is.
    spaces: collections
      .map((c) => ({
        id: c.id,
        slug: c.slug,
        name: c.name,
        externallyManaged: c.externallyManaged,
      }))
      .sort((a, b) => a.name.localeCompare(b.name, "sv")),
    rows,
    driftChecked: delivery.driftChecked,
  };
}

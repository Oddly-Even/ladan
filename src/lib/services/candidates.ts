/**
 * Service-candidate projection — the read model behind the /services page
 * before any service rows exist. It re-groups the CURRENT control plane
 * (grants + bindings + chat endpoints + collection ceilings) into
 * operator-outcome shaped "service candidates" without touching the database
 * schema or runtime behaviour: a candidate is a grant that something
 * downstream actually serves (an integration binding, an enabled chat
 * endpoint, or live direct-MCP use), enriched with the knowledge its ceiling
 * reaches. Headless grants nothing consumes are listed separately as
 * technical access — they are plumbing, not services.
 *
 * `projectServiceCandidates` is pure (unit-tested, no DB); `loadServiceCandidates`
 * is the thin loader that assembles its inputs from the same sources the chain
 * surfaces already use (`delivery-status`, the integration registry).
 */
import { listApiKeys } from "@/lib/auth/api-keys";
import { listAllChannelGrantIds } from "@/lib/services/store";
import { listCollections } from "@/lib/providers/collections";
import { listAllIntegrationConnections } from "@/lib/integrations/registry";
import {
  resolveDeliveryStatuses,
  type GrantDeliveryState,
  type GrantDeliveryStatus,
} from "@/lib/chain/delivery-status";

/** Where a candidate service meets its users — derived, never stored. */
export type CandidateChannel =
  | {
      type: "integration";
      /** `grant_target_binding.target_type` (eneo | openwebui | future vendors). */
      targetType: string;
      /** Vendor display name from the integration registry ("Eneo"). */
      vendorLabel: string;
      /** The paired connection's operator label, when the connection still exists. */
      connectionLabel: string | null;
      hubHref: string | null;
    }
  | { type: "chat"; endpointId: string; slug: string; name: string }
  | { type: "mcp" };

export type CandidateReview =
  /** Unrestricted ceiling — the grant must be restricted before adoption. */
  | "unrestrictedGrant"
  /** Provisioned but drifted — the downstream tool serves a stale config. */
  | "outOfSync";

export type ServiceCandidate = {
  apiKeyId: string;
  /** Candidate display name (the grant's name — the operator renames on adopt). */
  name: string;
  /** Grouping bucket the minting path recorded, when any ("Eneo · Kommunhub"). */
  groupLabel: string | null;
  channels: CandidateChannel[];
  state: GrantDeliveryState;
  /**
   * The knowledge the candidate's grant reaches. Empty + `unrestricted` ⇒ the
   * grant reaches EVERY collection (surfaced as a review flag, never silently
   * expanded into a knowledge list).
   */
  collections: { id: string; slug: string; name: string }[];
  unrestricted: boolean;
  needsReview: CandidateReview[];
};

/** A headless grant nothing serves — plumbing, listed apart from candidates. */
export type TechnicalAccessEntry = {
  apiKeyId: string;
  name: string;
  groupLabel: string | null;
  /** Whether the grant has ever authenticated a caller. */
  everUsed: boolean;
};

export type ServiceCandidateProjection = {
  candidates: ServiceCandidate[];
  technicalAccess: TechnicalAccessEntry[];
};

/** The slice of a grant the projection reads — narrow on purpose (testable). */
export type CandidateGrantInput = {
  id: string;
  name: string;
  groupLabel: string | null;
  lastUsedAt: Date | null;
  /** Collection ceiling. `null` ⇒ unrestricted; `[]` ⇒ reaches nothing. */
  collectionIds: string[] | null;
};

export type CandidateProjectionInputs = {
  /** Non-revoked grants with their scope (revoked grants are never candidates). */
  grants: CandidateGrantInput[];
  /** Delivery statuses for those grants (same resolution the chain uses). */
  statuses: GrantDeliveryStatus[];
  collections: { id: string; slug: string; name: string }[];
  /** Flattened integration connections, for channel vendor/connection labels. */
  connections: {
    connectionId: string;
    vendorKey: string;
    vendorLabel: string;
    connectionLabel: string;
    hubHref: string;
  }[];
  /**
   * Grants already attached to a persistent service as channels — excluded
   * from BOTH lists (they are services now, not candidates or plumbing).
   */
  adoptedGrantIds?: string[];
};

/**
 * Pure grouping: one candidate per grant that is actually served (integration
 * binding or enabled chat endpoint — `active`/`outOfSync` — or a headless
 * grant a live MCP client has authenticated with). Headless grants that have
 * never been used are technical access, not candidates — an unused "Flow"
 * grant must not read as an active service.
 */
export function projectServiceCandidates(
  inputs: CandidateProjectionInputs,
): ServiceCandidateProjection {
  const grantById = new Map(inputs.grants.map((g) => [g.id, g]));
  const collectionById = new Map(inputs.collections.map((c) => [c.id, c]));
  const connectionById = new Map(inputs.connections.map((c) => [c.connectionId, c]));
  const adopted = new Set(inputs.adoptedGrantIds ?? []);

  const candidates: ServiceCandidate[] = [];
  const technicalAccess: TechnicalAccessEntry[] = [];

  for (const status of inputs.statuses) {
    const grant = grantById.get(status.apiKeyId);
    if (!grant || adopted.has(grant.id)) continue;

    const served = status.deliveries.length > 0;
    const everUsed = grant.lastUsedAt !== null;
    if (!served && !everUsed) {
      technicalAccess.push({
        apiKeyId: grant.id,
        name: grant.name,
        groupLabel: grant.groupLabel,
        everUsed,
      });
      continue;
    }

    const needsReview: CandidateReview[] = [];
    if (status.unrestricted) needsReview.push("unrestrictedGrant");
    if (status.state === "outOfSync") needsReview.push("outOfSync");

    candidates.push({
      apiKeyId: grant.id,
      name: grant.name,
      groupLabel: grant.groupLabel,
      channels:
        status.deliveries.length > 0
          ? status.deliveries.map((delivery) => candidateChannel(delivery))
          : [{ type: "mcp" }],
      state: status.state,
      collections: (grant.collectionIds ?? []).flatMap((id) => {
        const c = collectionById.get(id);
        return c ? [{ id: c.id, slug: c.slug, name: c.name }] : [];
      }),
      unrestricted: status.unrestricted,
      needsReview,
    });
  }

  return { candidates, technicalAccess };

  function candidateChannel(delivery: GrantDeliveryStatus["deliveries"][number]): CandidateChannel {
    if (delivery.kind === "integration") {
      const conn = connectionById.get(delivery.connectionId);
      return {
        type: "integration",
        targetType: delivery.targetType,
        vendorLabel: conn?.vendorLabel ?? delivery.targetType,
        connectionLabel: conn?.connectionLabel ?? null,
        hubHref: conn?.hubHref ?? null,
      };
    }
    return {
      type: "chat",
      endpointId: delivery.endpointId,
      slug: delivery.slug,
      name: delivery.name,
    };
  }
}

/** Assemble the projection from source-of-truth. Read-only. */
export async function loadServiceCandidates(): Promise<ServiceCandidateProjection> {
  const [grants, collections, integrationConnections, adoptedGrantIds] = await Promise.all([
    listApiKeys(),
    listCollections(),
    listAllIntegrationConnections(),
    listAllChannelGrantIds(),
  ]);
  const active = grants.filter((g) => g.revokedAt === null);
  const { statuses } = await resolveDeliveryStatuses(active);
  return projectServiceCandidates({
    grants: active.map((g) => ({
      id: g.id,
      name: g.name,
      groupLabel: g.groupLabel,
      lastUsedAt: g.lastUsedAt,
      collectionIds: g.collectionIds,
    })),
    statuses,
    collections: collections.map((c) => ({ id: c.id, slug: c.slug, name: c.name })),
    connections: integrationConnections.flatMap(({ integration, connections }) =>
      connections.map((c) => ({
        connectionId: c.id,
        vendorKey: integration.key,
        vendorLabel: integration.vendorLabel,
        connectionLabel: c.label,
        hubHref: integration.hubHref,
      })),
    ),
    adoptedGrantIds,
  });
}

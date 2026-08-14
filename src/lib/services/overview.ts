/**
 * Service overview — the assembled read model behind /services/[slug]: the
 * persisted declaration (store) + per-channel delivery state (chain) + source
 * health for the declared knowledge + the derived lifecycle fold. Read-only;
 * every piece is resolved from the same sources the chain surfaces use, so a
 * service page can never disagree with the grant page it links to.
 */
import { loadApiKeyWithScope } from "@/lib/auth/api-keys";
import type { ApiKeySurface } from "@/lib/auth/surfaces";
import { resolveDeliveryStatuses, type GrantDeliveryStatus } from "@/lib/chain/delivery-status";
import { listAllIntegrationConnections } from "@/lib/integrations/registry";
import { loadSourceHealthOverview } from "@/lib/health/source-overview";
import { IMPLICIT_CAPABILITIES, type Capability } from "@/lib/mcp/tools/capabilities";
import type { ServiceChannelMode } from "@/lib/schemas/service";
import { runtimeEndpointFor, runtimeOpenApiUrlFor } from "@/lib/runtime/urls";
import type { GrantEndpoint } from "@/lib/mcp/grant-connections";
import { loadServiceBySlug, type ServiceDetail } from "./store";
import { resolveServiceLifecycle, type ServiceLifecycle } from "./lifecycle";
import {
  loadDocumentStatsByCollection,
  sumDocumentStats,
  type ServiceDocumentStats,
} from "./document-stats";
import type { CandidateChannel } from "./candidates";
import { listEnablementsForChannels, type ChannelEnablementRow } from "./channel-enablements";

export type ServiceOverviewChannel = ServiceDetail["channels"][number] & {
  /** Where the channel meets its users — same derivation as the candidates. */
  channel: CandidateChannel | null;
  /**
   * The channel's reach list — where its one registration is enabled at the
   * destination (spaces, assistants, discovered side-attachments). Ordered by
   * creation; empty for direct-MCP channels and never-provisioned ones.
   */
  enablements: ChannelEnablementRow[];
  deliveryState: GrantDeliveryStatus["state"] | null;
  /** `[]` ⇒ unrestricted (explicitly approved at attach time). */
  /** The channel grant's ceiling. `null` ⇒ unrestricted; `[]` ⇒ reaches nothing. */
  grantCollectionIds: string[] | null;
  unrestricted: boolean;
  /** The grant's capability ceiling. `null` ⇒ every implicit tool bundle. */
  capabilities: Capability[] | null;
  /** Wire surfaces on which this channel's grant can authenticate. */
  grantSurfaces: ApiKeySurface[];
};

export type ServiceOverview = {
  detail: ServiceDetail;
  channels: ServiceOverviewChannel[];
  /** Failing/attention source count per declared collection id. */
  sourceAttention: { collectionId: string; count: number }[];
  lifecycle: ServiceLifecycle;
  /**
   * The MCP endpoint URL(s) an external client points at to reach the service —
   * the "use it manually" answer when no chat integration is configured. One
   * entry per direct-MCP channel: its own derived runtime endpoint, whose tool
   * surface comes from that channel's grant. See docs/runtime-endpoint.md.
   */
  endpoints: GrantEndpoint[];
};

/**
 * Everything a service overview needs that is NOT service-specific. Source
 * health, the integration registry, and the grant delivery statuses (whose
 * drift check loads its own instance-wide provisioning context) are identical
 * for every service on a page — resolving them per service made the registry
 * cost O(services × instance size). Build once, hand to every service.
 */
export type ServiceOverviewContext = {
  sourceHealth: Awaited<ReturnType<typeof loadSourceHealthOverview>>;
  connectionById: Map<string, { vendorLabel: string; connectionLabel: string; hubHref: string }>;
  grantById: Map<string, NonNullable<Awaited<ReturnType<typeof loadApiKeyWithScope>>>>;
  statusByGrant: Map<string, GrantDeliveryStatus>;
  documentsByCollection: Map<string, ServiceDocumentStats>;
  enablementsByChannel: Map<string, ChannelEnablementRow[]>;
};

/**
 * Resolve the shared context for a set of services in a constant number of
 * round trips. `resolveDeliveryStatuses` is called ONCE with every service's
 * active grants, so the batched drift check loads its provisioning context a
 * single time and the `DRIFT_CHECK_MAX` guard applies to the real total instead
 * of being bypassed per service.
 */
export async function buildServiceOverviewContext(
  details: ServiceDetail[],
): Promise<ServiceOverviewContext> {
  const grantIds = [...new Set(details.flatMap((d) => d.channels.map((c) => c.apiKeyId)))];
  const collectionIds = [
    ...new Set(details.flatMap((d) => d.collections.map((c) => c.collectionId))),
  ];

  const channelIds = details.flatMap((d) => d.channels.map((c) => c.id));
  const [
    grants,
    sourceHealth,
    integrationConnections,
    documentsByCollection,
    enablementsByChannel,
  ] = await Promise.all([
    grantIds.length > 0
      ? Promise.all(grantIds.map((id) => loadApiKeyWithScope(id)))
      : Promise.resolve([]),
    loadSourceHealthOverview(),
    listAllIntegrationConnections(),
    loadDocumentStatsByCollection(collectionIds),
    listEnablementsForChannels(channelIds),
  ]);

  const grantById = new Map(grants.flatMap((g) => (g ? ([[g.id, g]] as const) : [])));
  const activeGrants = grants.filter(
    (g): g is NonNullable<(typeof grants)[number]> => g !== null && g.revokedAt === null,
  );
  // Drift stays forced: `channelOutOfSync` is an attention-tier issue, so
  // letting the DRIFT_CHECK_MAX guard switch it off would silently hide broken
  // services at exactly the scale this page is built for. Batching is what
  // makes that affordable — the provisioning context now loads once for every
  // binding instead of once per service.
  const { statuses } = await resolveDeliveryStatuses(activeGrants, { checkDrift: true });
  const statusByGrant = new Map(statuses.map((s) => [s.apiKeyId, s]));

  const connectionById = new Map(
    integrationConnections.flatMap(({ integration, connections }) =>
      connections.map(
        (c) =>
          [
            c.id,
            {
              vendorLabel: integration.vendorLabel,
              connectionLabel: c.label,
              hubHref: integration.hubHref,
            },
          ] as const,
      ),
    ),
  );

  return {
    sourceHealth,
    connectionById,
    grantById,
    statusByGrant,
    documentsByCollection,
    enablementsByChannel,
  };
}

export async function loadServiceOverview(slug: string): Promise<ServiceOverview | null> {
  const detail = await loadServiceBySlug(slug);
  if (!detail) return null;
  return buildServiceOverview(detail, await buildServiceOverviewContext([detail]));
}

export function buildServiceOverview(
  detail: ServiceDetail,
  ctx: ServiceOverviewContext,
): ServiceOverview {
  const { sourceHealth, connectionById, grantById, statusByGrant, enablementsByChannel } = ctx;
  const documents = sumDocumentStats(
    ctx.documentsByCollection,
    detail.collections.map((c) => c.collectionId),
  );

  const channels: ServiceOverviewChannel[] = detail.channels.map((c) => {
    const grant = grantById.get(c.apiKeyId);
    const status = statusByGrant.get(c.apiKeyId) ?? null;
    // `null` ⇒ unrestricted; `[]` ⇒ an explicit ceiling reaching nothing. A
    // missing grant (revoked/deleted) reads as an empty ceiling, not as "all".
    const grantCollectionIds = grant ? grant.collectionIds : [];
    return {
      ...c,
      channel:
        c.mode === "direct_mcp"
          ? { type: "mcp" }
          : status
            ? toChannel(status, c.mode, connectionById)
            : null,
      enablements: enablementsByChannel.get(c.id) ?? [],
      deliveryState: status?.state ?? null,
      grantCollectionIds,
      unrestricted: grantCollectionIds === null,
      capabilities: grant?.capabilities ?? null,
      grantSurfaces: grant?.surfaces ?? [],
    };
  });

  const attentionBySlug = new Map<string, number>();
  for (const entry of sourceHealth.attention) {
    attentionBySlug.set(entry.collectionSlug, (attentionBySlug.get(entry.collectionSlug) ?? 0) + 1);
  }
  const sourceAttention = detail.collections.map((c) => ({
    collectionId: c.collectionId,
    count: attentionBySlug.get(c.slug) ?? 0,
  }));

  const lifecycle = resolveServiceLifecycle({
    declaredCollectionIds: detail.collections.map((c) => c.collectionId),
    capabilityScope: detail.capabilityScope,
    channels: channels.map((c) => ({
      apiKeyId: c.apiKeyId,
      label: c.label,
      mode: c.mode,
      grantRevoked: c.grantRevoked,
      deliveryState: c.deliveryState,
      grantCollectionIds: c.grantCollectionIds,
      unrestricted: c.unrestricted && !c.grantRevoked,
      grantCapabilities: c.capabilities ?? [...IMPLICIT_CAPABILITIES],
      grantSurfaces: c.grantSurfaces,
      deliveredKinds: [...new Set(statusByGrant.get(c.apiKeyId)?.deliveries.map((d) => d.kind))],
      hasPublicationTarget: c.publicationTarget !== null,
      lastOperationError: c.lastOperationError,
    })),
    sourceAttention,
    purpose: detail.purpose,
    audience: detail.audience,
    documents,
    origin: detail.origin,
    migrationReviewed: detail.migrationReviewedAt !== null,
  });

  // One URL per direct-MCP channel: the channel's own runtime endpoint. It
  // exists as soon as the channel row does, so there is nothing to resolve and
  // nothing to be unreachable — and no dependence on the service having a
  // corpus, which a file-analysis service never will. SSO channels are excluded:
  // they hand out no bearer, so there is no copyable URL + credential pair.
  const endpoints: GrantEndpoint[] = detail.channels
    .filter((c) => c.mode === "direct_mcp" && c.credentialMode === "api_key" && !c.grantRevoked)
    .map((c) => ({
      slug: detail.slug,
      name: c.label,
      mcpUrl: runtimeEndpointFor(c.channelRef),
      openApiUrl: runtimeOpenApiUrlFor(c.channelRef),
      authMode: "api_key" as const,
    }));

  return { detail, channels, sourceAttention, lifecycle, endpoints };
}

function toChannel(
  status: GrantDeliveryStatus,
  mode: ServiceChannelMode,
  connectionById: Map<string, { vendorLabel: string; connectionLabel: string; hubHref: string }>,
): CandidateChannel | null {
  const delivery =
    mode === "managed_integration"
      ? status.deliveries.find((entry) => entry.kind === "integration")
      : undefined;
  if (mode === "managed_integration" && delivery?.kind === "integration") {
    const conn = connectionById.get(delivery.connectionId);
    return {
      type: "integration",
      targetType: delivery.targetType,
      vendorLabel: conn?.vendorLabel ?? delivery.targetType,
      connectionLabel: conn?.connectionLabel ?? null,
      hubHref: conn?.hubHref ?? null,
    };
  }
  return null;
}

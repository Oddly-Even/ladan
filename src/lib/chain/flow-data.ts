/**
 * Flöde's data projection — the deployment seen as its knowledge services,
 * plus everything that belongs to none of them.
 *
 * The board used to be four peer lanes (källa → yta → åtkomst → verktyg). That
 * model predates the service aggregate: a source, a space, and a grant are now
 * PARTS of a service, not peers of it, and two service shapes cannot be drawn
 * in it at all — a `file_workbench` / `dataportal` service has no source and no
 * space, so a lane board renders a complete, publishable service as a severed
 * chain. So the spine is the service, and each row carries the service's own
 * anatomy in the vocabulary its detail page already uses:
 *
 *   Inmatning → Beteende → Kanal → Destination
 *
 * The genuinely unique job left for this page is the SECOND half: what is NOT
 * in a service. Spaces no service declares, grants no service channel owns,
 * connections nothing is bound to — that is where drift hides, and no other
 * surface answers it.
 *
 * Readable by every operator role, so this projection ships names and
 * connectivity ONLY — never bearers, token previews, or provider config. The
 * runtime endpoint URL is built by the VIEW from `channelRef`, and only for
 * operators who can manage grants. The integration test pins exactly that.
 */
import { listAllDataSources } from "@/lib/data-sources/data-sources";
import { listCollections } from "@/lib/providers/collections";
import { listApiKeys } from "@/lib/auth/api-keys";
import { findBindingsForGrants } from "@/lib/grants/target-bindings";
import { listAllIntegrationConnections } from "@/lib/integrations/registry";
import { mapServicesByCollectionIds, mapServicesByGrantIds } from "@/lib/services/relations";
import { loadServiceCommandView } from "@/lib/services/command-view";
import { enabledGroups, type ServiceCapabilityGroup } from "@/lib/services/capability-groups";
import { resolveInputPaths, type ServiceInputPath } from "@/lib/services/input-paths";
import type { ServiceOverviewChannel } from "@/lib/services/overview";
import type { ServiceLifecycleState } from "@/lib/services/lifecycle";
import type { ServiceChannelMode } from "@/lib/schemas/service";

/** Where a channel's users actually meet it. */
export type ServiceMapDestination =
  /**
   * A downstream tool (an Eneo space, an OpenWebUI model). `live` separates a
   * provisioned binding from a publication intent that has not landed yet —
   * both name their destination, only one is serving.
   */
  | { kind: "integration"; integrationLabel: string; destinationLabel: string; live: boolean }
  /** Served by the channel's own derived runtime endpoint (`/mcp/runtime/…`). */
  | { kind: "runtime"; channelRef: string }
  /** Managed publication with neither a binding nor a recorded destination. */
  | { kind: "pending" };

export type ServiceMapChannel = {
  id: string;
  label: string;
  mode: ServiceChannelMode;
  revoked: boolean;
  destination: ServiceMapDestination;
};

export type ServiceMapRow = {
  id: string;
  slug: string;
  name: string;
  state: ServiceLifecycleState;
  /** How content reaches the service: durable corpus / caller-supplied / external. */
  inputPaths: ServiceInputPath[];
  /** The declared spaces, with the source count each contributes. */
  spaces: { id: string; slug: string; name: string; sourceCount: number }[];
  /** What the service may DO, in the activity vocabulary the builder uses. */
  behavior: ServiceCapabilityGroup[];
  channels: ServiceMapChannel[];
};

/**
 * Everything outside every service. Not an error state by itself — a
 * standalone grant is legitimate — but this is the one view that surfaces it.
 */
export type ServiceMapOrphans = {
  /** Spaces no service declares, with the sources stranded in them. */
  spaces: { id: string; slug: string; name: string; sourceCount: number }[];
  /** Active grants that are not a service channel. */
  grants: { id: string; name: string }[];
  /** Configured integration connections with no grant bound to them. */
  connections: { id: string; vendorLabel: string; label: string; hubHref: string }[];
};

export type ServiceMapData = {
  services: ServiceMapRow[];
  orphans: ServiceMapOrphans;
  /** True when the deployment has no service at all — drives the empty state. */
  empty: boolean;
};

export async function loadServiceMap(): Promise<ServiceMapData> {
  const [view, collections, sources, grants, integrationConnections] = await Promise.all([
    loadServiceCommandView(),
    listCollections(),
    listAllDataSources(),
    listApiKeys(),
    listAllIntegrationConnections(),
  ]);

  // The manual_upload row is a container, not a source an operator added. It is
  // excluded from the source mix everywhere else (see `loadServiceSourceStats`),
  // so counting it here would make Flöde the only page reporting a phantom
  // source per space — which is exactly what the old lane board did.
  const sourceCountByCollection = new Map<string, number>();
  for (const source of sources) {
    if (source.kind === "manual_upload") continue;
    sourceCountByCollection.set(
      source.collectionId,
      (sourceCountByCollection.get(source.collectionId) ?? 0) + 1,
    );
  }

  const activeGrants = grants.filter((g) => g.revokedAt === null);
  const activeGrantIds = activeGrants.map((g) => g.id);
  const [servicesByCollection, serviceByGrant, bindings] = await Promise.all([
    mapServicesByCollectionIds(collections.map((c) => c.id)),
    mapServicesByGrantIds(activeGrantIds),
    findBindingsForGrants(activeGrantIds),
  ]);
  const boundConnectionIds = new Set(bindings.map((b) => b.connectionId));

  const services: ServiceMapRow[] = view.ordered.map((overview) => {
    const { detail, lifecycle, channels } = overview;
    return {
      id: detail.id,
      slug: detail.slug,
      name: detail.name,
      state: lifecycle.state,
      inputPaths: resolveInputPaths(detail.capabilityScope, detail.collections.length).paths,
      spaces: detail.collections.map((c) => ({
        id: c.collectionId,
        slug: c.slug,
        name: c.name,
        sourceCount: sourceCountByCollection.get(c.collectionId) ?? 0,
      })),
      behavior: enabledGroups(detail.capabilityScope),
      channels: channels.map((channel) => ({
        id: channel.id,
        label: channel.label,
        mode: channel.mode,
        revoked: channel.grantRevoked,
        destination: destinationFor(channel),
      })),
    };
  });

  return {
    services,
    orphans: {
      spaces: collections
        .filter((c) => (servicesByCollection.get(c.id)?.length ?? 0) === 0)
        .map((c) => ({
          id: c.id,
          slug: c.slug,
          name: c.name,
          sourceCount: sourceCountByCollection.get(c.id) ?? 0,
        }))
        .sort((a, b) => a.name.localeCompare(b.name, "sv")),
      grants: activeGrants
        .filter((g) => !serviceByGrant.has(g.id))
        .map((g) => ({ id: g.id, name: g.name }))
        .sort((a, b) => a.name.localeCompare(b.name, "sv")),
      connections: integrationConnections
        .flatMap(({ integration, connections }) =>
          connections
            .filter((c) => !boundConnectionIds.has(c.id))
            .map((c) => ({
              id: c.id,
              vendorLabel: integration.vendorLabel,
              label: c.label,
              hubHref: integration.hubHref,
            })),
        )
        .sort((a, b) => a.label.localeCompare(b.label, "sv")),
    },
    empty: services.length === 0,
  };
}

/**
 * A channel's destination, derived exactly as the service page derives it: a
 * live binding wins, a recorded publication target is the pending intent, and
 * a direct-MCP channel is served by its own runtime endpoint. The last case is
 * why the old board's Verktyg lane looked empty — it only ever drew bindings,
 * so every direct-MCP channel dead-ended one lane early.
 */
function destinationFor(channel: ServiceOverviewChannel): ServiceMapDestination {
  if (channel.channel?.type === "integration") {
    return {
      kind: "integration",
      integrationLabel:
        channel.publicationPresentation?.integrationLabel ?? channel.channel.vendorLabel,
      destinationLabel: channel.publicationPresentation?.destinationLabel ?? channel.label,
      live: true,
    };
  }
  if (channel.mode === "managed_integration") {
    const presentation = channel.publicationPresentation;
    return presentation
      ? {
          kind: "integration",
          integrationLabel: presentation.integrationLabel,
          destinationLabel: presentation.destinationLabel,
          live: false,
        }
      : { kind: "pending" };
  }
  return { kind: "runtime", channelRef: channel.channelRef };
}

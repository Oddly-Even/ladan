/**
 * The Flöde board's data projection — names, kinds, and connectivity only.
 * Flöde is the in-app system map and is readable by every operator role, so
 * this projection must never carry bearers, token previews, or config blobs;
 * the integration test guards exactly that.
 */
import { listAllDataSources } from "@/lib/data-sources/data-sources";
import { listCollections } from "@/lib/providers/collections";
import { listApiKeys } from "@/lib/auth/api-keys";
import { findBindingsForGrants } from "@/lib/grants/target-bindings";
import { listCompletionEndpoints } from "@/lib/completion-endpoints/store";
import { listAllIntegrationConnections } from "@/lib/integrations/registry";
import { listTopLevelTopics } from "@/lib/topics/queries";
import { mapServicesByCollectionIds, mapServicesByGrantIds } from "@/lib/services/relations";

export type FlowData = {
  sources: {
    id: string;
    name: string;
    kind: string;
    collectionId: string;
    attention: boolean;
  }[];
  spaces: { id: string; slug: string; name: string }[];
  deliveries: {
    id: string;
    name: string;
    /** Collection ceiling. `null` ⇒ unrestricted (every space); `[]` ⇒ none. */
    spaceIds: string[] | null;
    toolKey: string | null;
  }[];
  tools: { key: string; vendor: string; label: string; href: string }[];
  /** Top-level mined topics per space — the sources lane's aggregate altitude. */
  topics: { id: string; spaceId: string; label: string; docCount: number }[];
  /**
   * The service LENS (not a fifth lane): each service with the deliveries
   * (channel grants) and spaces it declares, so selecting one highlights its
   * whole chain across the four technical lanes.
   */
  services: {
    id: string;
    slug: string;
    name: string;
    deliveryIds: string[];
    spaceIds: string[];
  }[];
};

export async function loadFlowData(opts: {
  locale: string;
  /** Localized vendor label for quickstart-chat endpoints in the tools lane. */
  chatToolLabel: string;
}): Promise<FlowData> {
  const { locale } = opts;
  const [sources, collections, grants, chatEndpoints, integrationConnections] = await Promise.all([
    listAllDataSources(),
    listCollections(),
    listApiKeys(),
    listCompletionEndpoints(),
    listAllIntegrationConnections(),
  ]);
  // The topic altitude: on selection the sources lane shows the connected
  // spaces' mined topics instead of unbounded source cards.
  const topics = await listTopLevelTopics(collections.map((c) => c.id));
  const activeGrants = grants.filter((g) => g.revokedAt === null);
  const [serviceByGrant, servicesByCollection] = await Promise.all([
    mapServicesByGrantIds(activeGrants.map((g) => g.id)),
    mapServicesByCollectionIds(collections.map((c) => c.id)),
  ]);
  // Fold the two relation maps into one aggregate per service.
  const serviceAgg = new Map<
    string,
    { id: string; slug: string; name: string; deliveryIds: string[]; spaceIds: string[] }
  >();
  const aggFor = (ref: { id: string; slug: string; name: string }) => {
    const existing = serviceAgg.get(ref.id);
    if (existing) return existing;
    const created = { id: ref.id, slug: ref.slug, name: ref.name, deliveryIds: [], spaceIds: [] };
    serviceAgg.set(ref.id, created);
    return created;
  };
  for (const [grantId, ref] of serviceByGrant) aggFor(ref).deliveryIds.push(grantId);
  for (const [collectionId, refs] of servicesByCollection) {
    for (const ref of refs) aggFor(ref).spaceIds.push(collectionId);
  }
  const bindings = await findBindingsForGrants(activeGrants.map((g) => g.id));
  const bindingByGrant = new Map(bindings.map((b) => [b.apiKeyId, b]));
  // A chat grant's tool is the completion endpoint that owns it.
  const chatEndpointByGrant = new Map(
    chatEndpoints.flatMap((e) => (e.grantId ? [[e.grantId, e] as const] : [])),
  );

  return {
    sources: sources.map((s) => ({
      id: s.id,
      name: s.name,
      kind: s.kind,
      collectionId: s.collectionId,
      attention: s.failedDocumentCount > 0,
    })),
    // Every space, including externally managed (Eneo-provisioned) ones —
    // their sources and deliveries render in the other lanes, so hiding the
    // space itself would break the selection trace.
    spaces: collections
      .map((c) => ({ id: c.id, slug: c.slug, name: c.name }))
      .sort((a, b) => a.name.localeCompare(b.name, "sv")),
    deliveries: activeGrants.map((g) => {
      const binding = bindingByGrant.get(g.id);
      const chat = chatEndpointByGrant.get(g.id);
      return {
        id: g.id,
        name: g.name,
        // null ⇒ unrestricted ceiling (reaches every space); [] ⇒ reaches none.
        spaceIds: g.collectionIds,
        toolKey: binding ? `conn:${binding.connectionId}` : chat ? `chat:${chat.id}` : null,
      };
    }),
    tools: [
      ...integrationConnections.flatMap(({ integration, connections }) =>
        connections.map((c) => ({
          key: `conn:${c.id}`,
          vendor: integration.vendorLabel,
          label: c.label,
          href: integration.hubHref,
        })),
      ),
      ...chatEndpoints.map((e) => ({
        key: `chat:${e.id}`,
        vendor: opts.chatToolLabel,
        label: e.name,
        href: "/completion-endpoints",
      })),
    ],
    topics: topics.map((topic) => ({
      id: topic.id,
      spaceId: topic.collectionId,
      label: locale === "en" ? topic.labelEn : topic.labelSv,
      docCount: topic.docCount,
    })),
    services: [...serviceAgg.values()].sort((a, b) => a.name.localeCompare(b.name, "sv")),
  };
}

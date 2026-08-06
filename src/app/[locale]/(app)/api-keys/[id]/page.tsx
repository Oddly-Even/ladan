import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import type { Metadata } from "next";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { authorize, requireCan } from "@/lib/auth/authz";
import { getSession } from "@/lib/auth/session";
import { loadCreators } from "@/lib/audit/creators";
import { CreatedByMeta } from "@/components/ui/created-by";
import { loadConfig } from "@/lib/config";
import { listSessions } from "@/lib/sessions/queries";
import {
  loadApiKeyWithScope,
  listApiKeyGroupLabels,
  listApiKeyTagOptions,
  listRelatedGrants,
} from "@/lib/auth/api-keys";
import { listCollectionTagOptions } from "@/lib/resource-tags";
import {
  listMcpServers,
  listOAuthServersBackedByGrant,
  listToolKindsForMcpServer,
} from "@/lib/mcp/mcp-servers";
import { capabilitiesForToolKind, type Capability } from "@/lib/mcp/tools/capabilities";
import { listCompletionModelOptions } from "@/lib/providers/completion-models";
import { resolveGrantConnections } from "@/lib/mcp/grant-connections";
import { findBindingForGrant } from "@/lib/grants/target-bindings";
import { computeProvisionFingerprint } from "@/lib/grants/provision-fingerprint";
import { mapServicesByGrantIds } from "@/lib/services/relations";
import { ServiceOwnerNotice } from "../../_components/service-refs";
import { listConnections as listOpenWebUiConnections } from "@/lib/openwebui/connection";
import { listConnections as listEneoConnections } from "@/lib/eneo/connection";
import { listCollectionTabularStates, listCollectionsWithStats } from "@/lib/providers/collections";
import { grantCostFor, grantUsageSummary } from "@/lib/usage/summary";
import { listGapClusters } from "@/lib/analytics/gap-clusters";
import { evalRunCosts, listRunsForGrant } from "@/lib/eval/store";
import type { EvalRunStatus } from "@/lib/eval/types";
import { CostAmounts } from "@/components/cost-amounts";
import {
  apiKeyEffectiveToolsAction,
  apiKeyLaunchKitAction,
  apiKeySteeringPromptAction,
} from "@/app/actions/api-key-playground";
import { ApiKeyConnectPanel } from "./_components/api-key-connect-panel";
import { ApiKeySteeringPromptPanel } from "./_components/api-key-steering-prompt-panel";
import { ApiKeyLaunchKitPanel } from "./_components/api-key-launch-kit-panel";
import { ApiKeyEffectiveToolsPanel } from "./_components/api-key-effective-tools-panel";
import { ApiKeyPlaygroundPanel } from "./_components/api-key-playground-panel";
import { ApiKeyAccessEditor } from "./_components/api-key-access-editor";
import { ApiKeyManageActions } from "./_components/api-key-manage-actions";
import { ApiKeyRelationCard } from "./_components/api-key-relation-card";
import { ApiKeyKnowledgeCard } from "./_components/api-key-knowledge-card";
import { ApiKeyDetailHeader } from "./_components/api-key-detail-header";
import { ApiKeyDetailTabs } from "./_components/api-key-detail-tabs";
import { ApiKeyReachStrip } from "./_components/api-key-reach-strip";
import { API_KEY_DETAIL_TABS, type ApiKeyDetailTab } from "./_components/api-key-detail-tabs-meta";
import { ApiKeyGroupingCard } from "./_components/api-key-grouping-card";
import { ApiKeyQualityPanel, type QualityEvalRun } from "./_components/api-key-quality-panel";
import { ApiKeyEconomyPanel } from "./_components/api-key-economy-panel";
import { ApiKeyPushSourcesCard } from "./_components/api-key-push-sources-card";
import { ApiKeyProvisionPanel } from "../_components/api-key-provision-panel";
import { EmptyState } from "@/components/ui/empty-state";
import { Footprints } from "lucide-react";
import { SessionList } from "../../sessions/_components/session-list";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ id: string }>;
}): Promise<Metadata> {
  const { id } = await params;
  const key = await loadApiKeyWithScope(id);
  const t = await getTranslations("ApiKeys.page");
  return { title: key ? `${key.name} · ${t("title")}` : t("title") };
}

export default async function ApiKeyDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  await requireCan("manage", "ApiKey");
  const { id } = await params;
  const { tab } = await searchParams;
  // The session viewer tab needs the deployment flag on AND audit-log read.
  const { ability } = await authorize();
  const showSessions = loadConfig().SESSION_VIEWER_ENABLED && ability.can("read", "AuditLog");
  const requestedTab = (API_KEY_DETAIL_TABS as readonly string[]).includes(tab ?? "")
    ? (tab as ApiKeyDetailTab)
    : "connect";
  const initialTab: ApiKeyDetailTab =
    requestedTab === "sessions" && !showSessions ? "connect" : requestedTab;
  const [
    key,
    servers,
    collections,
    tagOptions,
    groupLabels,
    collectionTagOptions,
    effectiveEndpoints,
    steeringPrompt,
    launchKit,
    t,
    tList,
    tProvision,
    fmt,
    tabularStates,
    binding,
    owuiConnections,
    eneoConnections,
    backingOAuthEndpoints,
    relatedGrants,
    completionModelOptions,
    serviceMap,
  ] = await Promise.all([
    loadApiKeyWithScope(id),
    listMcpServers(),
    listCollectionsWithStats(),
    listApiKeyTagOptions(),
    listApiKeyGroupLabels(),
    listCollectionTagOptions(),
    apiKeyEffectiveToolsAction(id),
    apiKeySteeringPromptAction(id),
    apiKeyLaunchKitAction(id),
    getTranslations("ApiKeys.detail"),
    getTranslations("ApiKeys.list"),
    getTranslations("ApiKeys.provision"),
    getFormatter(),
    listCollectionTabularStates(),
    findBindingForGrant(id),
    listOpenWebUiConnections(),
    listEneoConnections(),
    listOAuthServersBackedByGrant(id),
    listRelatedGrants(id),
    listCompletionModelOptions(),
    mapServicesByGrantIds([id]),
  ]);
  if (!key) notFound();

  // The owning service (with channel label + mode) when this grant is a
  // service channel — drives the owner-notice treatment across the tabs.
  const serviceChannel = serviceMap.get(id) ?? null;

  // A live chat integration (OpenWebUI or Eneo) earns the provision panel prime
  // placement on the Connect tab; without any, the panel is a feature-promo CTA
  // in the trailing slot.
  const hasIntegration = owuiConnections.length > 0 || eneoConnections.length > 0;
  // Human-readable target for the bound row: Eneo records the space name in
  // targetMeta (targetRef is the space id/UUID); OpenWebUI's targetRef is the
  // model id, which is already readable.
  const bindingLabel = binding
    ? binding.targetType === "eneo"
      ? (binding.targetMeta?.spaceName ?? binding.targetRef)
      : binding.targetRef
    : null;
  // Drift: does the grant's current state still match what was last pushed to the
  // target? If not, the panel offers a one-click sync. A null current fingerprint
  // means the grant vanished (impossible here) — treat as not-stale.
  const provisionFingerprint = binding
    ? await computeProvisionFingerprint(key.id, binding.targetType)
    : null;
  const provisionStale = Boolean(
    binding &&
    provisionFingerprint !== null &&
    provisionFingerprint !== binding.provisionedFingerprint,
  );

  // Trailing-30-day serving cost attributed to this grant (per currency), plus
  // the quality/economy tab data: open gaps inside the grant's collection
  // ceiling (undefined ceiling ⇒ unrestricted ⇒ all clusters are in reach; an
  // explicit empty ceiling matches nothing), eval runs whose arms exercised
  // this grant, and the per-phase spend rollup.
  const ceilingIds = key.collectionIds ?? undefined;
  const [grantCost, qualityGaps, grantRuns, grantSummary] = await Promise.all([
    grantCostFor(id),
    listGapClusters({ status: "open", collectionIds: ceilingIds }),
    listRunsForGrant(id),
    grantUsageSummary(id),
  ]);
  const runCosts = await evalRunCosts(grantRuns.map((r) => r.run.id));
  const qualityRuns: QualityEvalRun[] = grantRuns.map(({ run, setId, setName }) => ({
    id: run.id,
    setId,
    setName,
    status: run.status as EvalRunStatus,
    createdAt: run.createdAt,
    compared: run.armB !== null,
    cost: runCosts.get(run.id) ?? null,
  }));

  // Recent sessions for this grant (governance), newest-first. Only when the
  // viewer is enabled and the operator can read the audit log.
  const grantSessions = showSessions
    ? (await listSessions({ grantId: id }, { page: 1, pageSize: 25 })).rows
    : [];

  // A chat-surface grant is owned by a completion endpoint: its bearer is
  // unusable on every wire and its scope is edited from the endpoint form, so
  // the grant page renders read-only with a pointer instead of the editors.
  const isChatGrant = key.surfaces.includes("chat");

  const collectionOptions = collections.map((c) => ({
    id: c.id,
    slug: c.slug,
    name: c.name,
    tabularState: tabularStates.get(c.id),
  }));

  // Endpoints this grant can reach. When it's anchored to specific knowledge
  // bases, resolve those collections to the endpoints whose template parameters
  // reference them; otherwise fall back to the server axis. Then drop endpoints
  // where the grant's capability ceiling clamps to zero tools (it authenticates
  // there but sees nothing — a management-only grant shouldn't be pointed at a
  // data endpoint): the effective-tools action already computed exactly that
  // set.
  const connections = await resolveGrantConnections(key, servers);
  const effectiveSlugs = new Set(effectiveEndpoints.map((e) => e.slug));
  // The Connect panel's instructions are bearer-based, so oauth-mode endpoints
  // (per-user JWTs — the grant is their backing scope, not their credential)
  // stay out of it.
  const connectEndpoints = connections.endpoints.filter(
    (e) => effectiveSlugs.has(e.slug) && e.authMode === "api_key",
  );
  const playgroundEndpoints = connectEndpoints.map((s) => ({ slug: s.slug, name: s.name }));

  // Which capabilities a reachable endpoint actually materializes a tool for —
  // the honest input to the picker's "no endpoint exposes this" warning. Uses the
  // full reachable set (BEFORE the capability clamp, so it isn't circular): a
  // capability is "live" iff some reachable endpoint's template emits a tool in
  // its bundle. Maps each endpoint's materialized kinds through
  // `capabilitiesForToolKind`.
  const reachableSlugs = new Set(connections.endpoints.map((e) => e.slug));
  const reachableCapabilities = new Set<Capability>();
  for (const server of servers) {
    if (!reachableSlugs.has(server.slug)) continue;
    for (const kind of await listToolKindsForMcpServer(server)) {
      for (const cap of capabilitiesForToolKind(kind)) reachableCapabilities.add(cap);
    }
  }

  const session = await getSession();
  const createdBy = (await loadCreators("api_key", [key.id])).get(key.id) ?? null;

  // The knowledge the grant serves: its ceiling resolved against the loaded
  // collection stats (a null ceiling ⇒ unrestricted ⇒ every yta; an explicit
  // empty ceiling ⇒ none). Feeds both the reach strip's linked chips and the
  // Kunskap card on the Översikt tab.
  const ceiling = key.collectionIds;
  const coveredCollections =
    ceiling === null ? collections : collections.filter((c) => ceiling.includes(c.id));
  const knowledgeCard = (
    <ApiKeyKnowledgeCard
      collections={coveredCollections.map((c) => ({
        id: c.id,
        slug: c.slug,
        name: c.name,
        sourceCount: c.sourceCount,
        fileCount: c.fileCount,
        lastCrawlStartedAt: c.lastCrawlStartedAt,
      }))}
      unrestricted={ceiling === null}
      totalCount={collections.length}
    />
  );

  // The reach strip's inputs — everything already fetched above. The space
  // chips resolve through the loaded collections (name + slug, so each chip
  // links to its yta); the MCP tool count sums the effective (ceiling-clamped)
  // tools across reachable endpoints.
  const reachStrip = (
    <ApiKeyReachStrip
      spaces={{
        items:
          ceiling === null ? [] : coveredCollections.map((c) => ({ name: c.name, slug: c.slug })),
        total: collections.length,
      }}
      capabilities={key.capabilities}
      mcpToolCount={
        key.surfaces.includes("mcp")
          ? effectiveEndpoints.reduce((sum, e) => sum + e.tools.length, 0)
          : null
      }
      rest={key.surfaces.includes("rest")}
      linkedLabel={binding ? tProvision(`integration.${binding.targetType}`) : null}
      reachesNothing={!isChatGrant && connectEndpoints.length === 0}
      showEditLink={!isChatGrant}
    />
  );

  return (
    <div>
      <ApiKeyDetailHeader
        apiKeyId={key.id}
        name={key.name}
        tokenPreview={key.tokenPreview}
        surfaces={key.surfaces}
        capabilityCount={key.capabilities === null ? null : key.capabilities.length}
        collectionCount={ceiling?.length ?? 0}
        lastUsedAt={key.lastUsedAt}
        revoked={key.revokedAt !== null}
        service={serviceChannel}
      />

      <div className="mt-5">
        <ApiKeyDetailTabs
          initialTab={initialTab}
          topSlot={reachStrip}
          connect={
            isChatGrant ? (
              // Scope editing belongs to the endpoint, but viewing/adding to
              // the knowledge is a collection operation — it applies to chat
              // grants too, so the Kunskap card renders above the notice.
              <div className="grid gap-4">
                {knowledgeCard}
                {serviceChannel ? (
                  <ServiceOwnerNotice service={serviceChannel} anchor="channels" />
                ) : (
                  <ChatGrantNotice />
                )}
              </div>
            ) : (
              (() => {
                // A service channel's destination is the service's publication
                // intent — the provision panel's provision/unprovision/sync
                // verbs are rejected for it, so the owner notice takes its
                // slot instead.
                const provisionPanel = serviceChannel ? (
                  <ServiceOwnerNotice service={serviceChannel} anchor="channels" />
                ) : (
                  <ApiKeyProvisionPanel
                    apiKeyId={key.id}
                    revoked={key.revokedAt !== null}
                    hasIntegration={hasIntegration}
                    stale={provisionStale}
                    binding={
                      binding
                        ? {
                            targetType: binding.targetType,
                            connectionId: binding.connectionId,
                            targetRef: binding.targetRef,
                            label: bindingLabel ?? binding.targetRef,
                          }
                        : null
                    }
                  />
                );
                return (
                  <div className="grid gap-4">
                    {/* Knowledge first: what the grant serves outranks how it's
                        wired. The connect plumbing keeps its bearer reveal but
                        is demoted by position. */}
                    {knowledgeCard}
                    {/* A live integration is the likely intent → prime placement above the
                        raw MCP-endpoint details. No integration → promo CTA in the trailing slot. */}
                    {hasIntegration ? provisionPanel : null}
                    <ApiKeyConnectPanel
                      apiKeyId={key.id}
                      name={key.name}
                      ceilinged={ceiling !== null}
                      endpoints={connectEndpoints}
                    />
                    <ApiKeySteeringPromptPanel prompt={steeringPrompt} />
                    {launchKit ? <ApiKeyLaunchKitPanel kit={launchKit} /> : null}
                    {hasIntegration ? null : provisionPanel}
                  </div>
                );
              })()
            )
          }
          access={
            isChatGrant ? (
              serviceChannel ? (
                <ServiceOwnerNotice service={serviceChannel} anchor="knowledge" />
              ) : (
                <ChatGrantNotice />
              )
            ) : (
              <ApiKeyAccessEditor
                // Re-key on the saved collection set so a funnel attach (which
                // revalidates this page) remounts the editor with fresh scope
                // rather than keeping its initial-state snapshot.
                key={ceiling === null ? "unrestricted" : ceiling.join(",")}
                apiKeyId={key.id}
                surfaces={key.surfaces}
                collectionIds={ceiling ?? []}
                capabilities={key.capabilities}
                unmappedUserAccess={key.unmappedUserAccess}
                bindings={key.bindings}
                collectionTagOptions={collectionTagOptions}
                collections={collectionOptions}
                reachableCapabilities={[...reachableCapabilities]}
                reachableEndpoints={connectEndpoints.map((e) => ({ slug: e.slug, name: e.name }))}
                completionModels={completionModelOptions.models}
                defaultCompletionModelId={completionModelOptions.defaultId}
                backingOAuthEndpoints={backingOAuthEndpoints}
                revoked={key.revokedAt !== null}
                service={serviceChannel}
              />
            )
          }
          quality={
            <ApiKeyQualityPanel gaps={qualityGaps} runs={qualityRuns} unrestricted={!ceilingIds} />
          }
          economy={<ApiKeyEconomyPanel totals={grantCost} summary={grantSummary} />}
          tools={
            // Tools panel goes in the playground's left column when there's a
            // playground (so file uploads sit in the right sidebar beside it),
            // else stands alone full-width.
            playgroundEndpoints.length > 0 ? (
              <ApiKeyPlaygroundPanel
                apiKeyId={key.id}
                name={key.name}
                endpoints={playgroundEndpoints}
                toolsSlot={
                  <ApiKeyEffectiveToolsPanel apiKeyId={key.id} endpoints={effectiveEndpoints} />
                }
              />
            ) : (
              <ApiKeyEffectiveToolsPanel apiKeyId={key.id} endpoints={effectiveEndpoints} />
            )
          }
          sessions={
            showSessions ? (
              grantSessions.length > 0 ? (
                <div className="mt-5">
                  <SessionList rows={grantSessions} showGrant={false} />
                </div>
              ) : (
                <EmptyState
                  icon={<Footprints className="size-5" strokeWidth={1.5} />}
                  title={t("sessions.emptyTitle")}
                  description={t("sessions.emptyDescription")}
                />
              )
            ) : null
          }
          settings={
            <div className="grid gap-4">
              <ApiKeyGroupingCard
                apiKeyId={key.id}
                origin={key.origin}
                groupLabel={key.groupLabel}
                tags={key.tags.map((t) => t.label)}
                tagSuggestions={tagOptions.map((o) => o.label)}
                groupSuggestions={groupLabels}
              />
              {key.surfaces.includes("rest") ? <ApiKeyPushSourcesCard apiKeyId={key.id} /> : null}
              <ApiKeyManageActions
                apiKeyId={key.id}
                name={key.name}
                revoked={key.revokedAt !== null}
                service={serviceChannel}
                channelMode={serviceChannel?.mode ?? null}
              />
              <ApiKeyRelationCard related={relatedGrants} />
              {/* Provenance + serving cost — lived in the old header block; the
                  compact one-row header has no room, so they land here. */}
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1">
                <CreatedByMeta
                  createdAtIso={new Date(key.createdAt).toISOString()}
                  createdBy={createdBy}
                  createdByIsSelf={
                    !!createdBy &&
                    createdBy.kind === "operator" &&
                    createdBy.ref === session?.userId
                  }
                />
                <span className="text-muted-foreground font-mono text-[12px]">
                  {grantCost.length > 0 ? (
                    <span className="inline-flex items-baseline gap-1">
                      <CostAmounts amounts={grantCost} formatter={fmt} inline />
                      <span>{tList("per30d")}</span>
                    </span>
                  ) : (
                    tList("cost30dNone")
                  )}
                </span>
              </div>
            </div>
          }
        />
      </div>
    </div>
  );
}

/**
 * Replaces the connect/access editors for a completion endpoint's chat grant —
 * the scope is owned by the endpoint, not editable here.
 */
async function ChatGrantNotice() {
  const t = await getTranslations("ApiKeys.chatGrant");
  return (
    <Card className="mt-5 grid gap-1 px-4 py-4">
      <span className="text-sm font-medium">{t("title")}</span>
      <p className="text-muted-foreground text-[12px]">{t("body")}</p>
      <Link
        href="/completion-endpoints"
        className="text-foreground hover:text-brand w-fit text-[12px] font-medium underline-offset-4 hover:underline"
      >
        {t("link")}
      </Link>
    </Card>
  );
}

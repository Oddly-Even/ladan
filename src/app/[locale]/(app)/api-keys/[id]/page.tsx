import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import type { Metadata } from "next";

import { KeyRound } from "lucide-react";

import { Link } from "@/i18n/navigation";
import { Card } from "@/components/ui/card";
import { PageHeader } from "@/components/ui/page-header";
import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Badge } from "@/components/ui/badge";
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
import { listConnections as listOpenWebUiConnections } from "@/lib/openwebui/connection";
import { listConnections as listEneoConnections } from "@/lib/eneo/connection";
import { listCollectionIdsWithTabularFiles, listCollections } from "@/lib/providers/collections";
import { grantCostFor } from "@/lib/usage/summary";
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
import { ApiKeyDetailTabs } from "./_components/api-key-detail-tabs";
import { API_KEY_DETAIL_TABS, type ApiKeyDetailTab } from "./_components/api-key-detail-tabs-meta";
import { ApiKeyGroupingCard } from "./_components/api-key-grouping-card";
import { ApiKeyPushSourcesCard } from "./_components/api-key-push-sources-card";
import { ApiKeyNameEditor } from "./_components/api-key-name-editor";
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
    tScope,
    fmt,
    tabularCollectionIds,
    binding,
    owuiConnections,
    eneoConnections,
    backingOAuthEndpoints,
    relatedGrants,
    completionModelOptions,
  ] = await Promise.all([
    loadApiKeyWithScope(id),
    listMcpServers(),
    listCollections(),
    listApiKeyTagOptions(),
    listApiKeyGroupLabels(),
    listCollectionTagOptions(),
    apiKeyEffectiveToolsAction(id),
    apiKeySteeringPromptAction(id),
    apiKeyLaunchKitAction(id),
    getTranslations("ApiKeys.detail"),
    getTranslations("ApiKeys.list"),
    getTranslations("ApiKeys.scope"),
    getFormatter(),
    listCollectionIdsWithTabularFiles(),
    findBindingForGrant(id),
    listOpenWebUiConnections(),
    listEneoConnections(),
    listOAuthServersBackedByGrant(id),
    listRelatedGrants(id),
    listCompletionModelOptions(),
  ]);
  if (!key) notFound();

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

  // Trailing-30-day serving cost attributed to this grant (per currency).
  const grantCost = await grantCostFor(id);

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
    hasTabularFiles: tabularCollectionIds.has(c.id),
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
  const connectEndpoints = connections.endpoints.filter((e) => effectiveSlugs.has(e.slug));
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

  return (
    <div>
      <PageHeader
        backHref="/api-keys"
        backLabel={t("backLabel")}
        title={<ApiKeyNameEditor apiKeyId={key.id} name={key.name} />}
        media={
          <Avatar size="lg" className="rounded-md">
            <AvatarFallback className="bg-brand-muted text-foreground rounded-md">
              <KeyRound className="size-5" strokeWidth={1.75} aria-hidden />
            </AvatarFallback>
          </Avatar>
        }
        subtitle={
          <span className="grid gap-2">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px]">
              <span>{tList("preview", { token: key.tokenPreview })}</span>
              <span aria-hidden>·</span>
              {key.surfaces.map((s) => (
                <Badge key={s} variant="soft" className="font-mono text-[11px]">
                  {tList(`surface.${s}`)}
                </Badge>
              ))}
              {key.capabilities !== null ? (
                <Badge variant="neutral" className="font-mono text-[11px]">
                  {tScope("capabilitiesCount", { count: key.capabilities.length })}
                </Badge>
              ) : null}
              {key.collectionIds.length > 0 ? (
                <Badge variant="neutral" className="font-mono text-[11px]">
                  {tScope("collectionsCount", { count: key.collectionIds.length })}
                </Badge>
              ) : null}
              {key.revokedAt ? (
                <>
                  <span aria-hidden>·</span>
                  <Badge variant="outline" className="font-mono text-[11px]">
                    {tList("revoked")}
                  </Badge>
                </>
              ) : null}
              <span aria-hidden>·</span>
              <span>
                {key.lastUsedAt
                  ? tList("lastUsed", { date: fmt.relativeTime(key.lastUsedAt) })
                  : tList("lastUsedNever")}
              </span>
              <span aria-hidden>·</span>
              {grantCost.length > 0 ? (
                <span className="inline-flex items-baseline gap-1">
                  <CostAmounts amounts={grantCost} formatter={fmt} inline />
                  <span>{tList("per30d")}</span>
                </span>
              ) : (
                <span>{tList("cost30dNone")}</span>
              )}
            </span>
            <CreatedByMeta
              createdAtIso={new Date(key.createdAt).toISOString()}
              createdBy={createdBy}
              createdByIsSelf={
                !!createdBy && createdBy.kind === "operator" && createdBy.ref === session?.userId
              }
            />
          </span>
        }
      />

      <div className="mt-5">
        <ApiKeyDetailTabs
          initialTab={initialTab}
          connect={
            isChatGrant ? (
              <ChatGrantNotice />
            ) : (
              (() => {
                const provisionPanel = (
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
                    {/* A live integration is the likely intent → prime placement above the
                        raw MCP-endpoint details. No integration → promo CTA in the trailing slot. */}
                    {hasIntegration ? provisionPanel : null}
                    <ApiKeyConnectPanel
                      apiKeyId={key.id}
                      name={key.name}
                      ceilinged={key.collectionIds.length > 0}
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
              <ChatGrantNotice />
            ) : (
              <ApiKeyAccessEditor
                // Re-key on the saved collection set so a funnel attach (which
                // revalidates this page) remounts the editor with fresh scope
                // rather than keeping its initial-state snapshot.
                key={key.collectionIds.join(",")}
                apiKeyId={key.id}
                grantName={key.name}
                surfaces={key.surfaces}
                collectionIds={key.collectionIds}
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
              />
            )
          }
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
              />
              <ApiKeyRelationCard related={relatedGrants} />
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

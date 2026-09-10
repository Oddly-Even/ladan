import type { Metadata } from "next";
import {
  integrationEndpointAuthModes,
  resolveServiceSurfaceSettingsHref,
} from "@/lib/integrations/registry";
import { idJagTrustedIssuer } from "@/lib/auth/as/idjag";
import { notFound, redirect } from "next/navigation";
import {
  ArrowUpRight,
  ArrowRight,
  Check,
  ChevronDown,
  CircleAlert,
  Clock,
  Tags,
  CodeXml,
  FileText,
  HeartPulse,
  Library,
  Lightbulb,
  MessagesSquare,
  Play,
  RefreshCw,
  ShieldCheck,
  TrendingUp,
  Users,
} from "lucide-react";
import { getFormatter, getTranslations } from "next-intl/server";

import { authorize } from "@/lib/auth/authz";
import { listCollectionsWithStats } from "@/lib/providers/collections";
import { listAllIntegrationConnections } from "@/lib/integrations/registry";
import { integrationHubHref, resolveServiceLaunchTarget } from "@/lib/integrations/registry";
import { listUploadedFilesForCollection } from "@/lib/files/uploaded-files";
import { collectionEmbeddingClearance } from "@/lib/confidentiality/checks";
import { loadServiceOverview, type ServiceOverview } from "@/lib/services/overview";
import type { ChannelEnablementRow } from "@/lib/services/channel-enablements";
import { getServiceRuntimePolicyCommand } from "@/lib/commands/services";
import { loadApiKeyWithScope } from "@/lib/auth/api-keys";
import { listResourceTags } from "@/lib/resource-tags";
import { ServiceAccessPolicy } from "./_components/service-access-policy";
import { authzFromSession } from "@/lib/auth/authz";
import { loadServiceChannelUpstreamCommand } from "@/lib/commands/services";
import { listCompletionModels } from "@/lib/providers/completion-models";
import { listRerankModels } from "@/lib/providers/rerank-models";
import { listTranscriptionModels } from "@/lib/providers/transcription-models";
import {
  ServiceRuntimePolicySection,
  type ServiceRuntimePolicyView,
} from "./_components/service-runtime-policy";
import { loadServiceQueryStats, type ServiceQueryStats } from "@/lib/services/query-stats";
import {
  countTabularFiles,
  loadServiceSourceStats,
  type SourceKindCounts,
} from "@/lib/services/source-stats";
import { listDisabledSourceTypes } from "@/lib/instance-settings/source-types";
import { listGapClusters } from "@/lib/analytics/gap-clusters";
import { listRunsForGrants } from "@/lib/eval/store";
import type { EvalRunSummary } from "@/lib/eval/types";
import { grantCostMap } from "@/lib/usage/summary";
import { CostAmounts } from "@/components/cost-amounts";
import { loadServiceBySlug } from "@/lib/services/store";
import { listVocabulary } from "@/lib/tag-vocabulary";
import { enabledGroups } from "@/lib/services/capability-groups";
import { resolveInputPaths } from "@/lib/services/input-paths";
import type { ServiceLifecycleIssue } from "@/lib/services/lifecycle";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { listResourceTagsById } from "@/lib/resource-tags";
import { ResourceTagEditor } from "@/app/[locale]/(app)/_components/resource-tag-editor";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { CopyRow } from "@/components/ui/copy-row";
import { PageHeader } from "@/components/ui/page-header";
import { StatStrip, StatTile } from "@/components/ui/stat-strip";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import {
  ChannelDestinationPath,
  ChannelIcon,
  channelCustomLabel,
  channelDisplayName,
  channelLine,
  channelRoleLabels,
} from "../_components/channel-meta";
import { issueContent, LIFECYCLE_TONE, topIssue } from "../_components/issue-content";
import { EditServiceDialog } from "./_components/edit-service-dialog";
import { MigrationReviewCard } from "./_components/migration-review-card";
import { ServiceBehaviorSwitches } from "./_components/service-behavior-switches";
import { DatasetCapabilityHint } from "./_components/dataset-capability-hint";
import { ServiceManageActions } from "./_components/service-manage-actions";
import { ServiceSectionNav } from "./_components/service-section-nav";
import { ChannelRowMenu } from "./_components/service-channel-actions";
import { ChannelUpstreamRow } from "./_components/channel-upstream-row";
import { ServiceChannelTest } from "./_components/service-channel-test";
import { PublishChannelDialog, RetryPublicationButton } from "./_components/service-publication";
import { ServiceKnowledgeSourceOptions } from "./_components/service-knowledge-source-options";
import { ServiceKnowledgeSlice } from "./_components/service-knowledge-slice";
import { ServiceUploadPanel, type ServiceKnowledgeFiles } from "./_components/service-upload-panel";
import {
  AddServiceCollectionDialog,
  CollectionRowMenu,
} from "./_components/service-knowledge-actions";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const [t, service] = await Promise.all([getTranslations("Services"), loadServiceBySlug(slug)]);
  return { title: `${service?.name ?? slug} – ${t("metaTitle")}` };
}

type ServicesT = Awaited<ReturnType<typeof getTranslations<"Services">>>;
type Formatter = Awaited<ReturnType<typeof getFormatter>>;

/**
 * The knowledge row's source mix — one part per kind with content, files from
 * the per-file count (the manual_upload container row itself is skipped).
 */
function sourceMixParts(
  kinds: SourceKindCounts | undefined,
  fileCount: number,
  t: ServicesT,
): string[] {
  const parts: string[] = [];
  if ((kinds?.web ?? 0) > 0) parts.push(t("detail.knowledgeMeta.mixWeb", { count: kinds!.web! }));
  if (fileCount > 0) parts.push(t("detail.knowledgeMeta.mixFiles", { count: fileCount }));
  if ((kinds?.dataset ?? 0) > 0)
    parts.push(t("detail.knowledgeMeta.mixDatasets", { count: kinds!.dataset! }));
  if ((kinds?.curated ?? 0) > 0)
    parts.push(t("detail.knowledgeMeta.mixCurated", { count: kinds!.curated! }));
  if ((kinds?.push ?? 0) > 0)
    parts.push(t("detail.knowledgeMeta.mixPush", { count: kinds!.push! }));
  return parts;
}

/**
 * One row of a channel's reach tree: the surface's arbitrary name, its role
 * noun, and its wiring verdict. `discovered` rows are reach found at the
 * destination that Ladan did not put there — same list, different badge.
 */
function ReachRow({
  row,
  name,
  roleLabel,
  t,
}: {
  row: ChannelEnablementRow;
  /** Display name when the row's vendor ref is not one (the personal-chat policy scope). */
  name?: string;
  roleLabel?: string;
  t: ServicesT;
}) {
  const statusKey = row.origin === "discovered" ? "discovered" : row.wired ? "active" : "detached";
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2 text-[13px]">
      <span className="min-w-0 font-medium break-words">{name ?? row.name ?? row.targetRef}</span>
      {roleLabel ? (
        <span className="text-muted-foreground font-mono text-[10.5px] tracking-[0.08em] uppercase">
          {roleLabel}
        </span>
      ) : null}
      <StatusBadge tone={statusKey === "active" ? "positive" : "warning"}>
        {t(`detail.upstream.enablement.${statusKey}`)}
      </StatusBadge>
    </div>
  );
}

/**
 * Which checklist row a lifecycle issue belongs to. Exhaustive on purpose (no
 * default): a new issue kind must be mapped here or typecheck fails — nothing
 * can silently drop out of the overview.
 */
function rowForIssue(kind: ServiceLifecycleIssue["kind"]): "knowledge" | "channels" {
  switch (kind) {
    case "noKnowledge":
    case "noDocuments":
    case "documentsFailed":
    case "sourceAttention":
      return "knowledge";
    case "noChannel":
    case "channelOperationFailed":
    case "migrationUnreviewed":
    case "channelOutOfSync":
    case "channelWaiting":
    case "channelRevoked":
    case "channelScopeExceeded":
    case "channelScopeMissing":
    case "channelUnrestricted":
    case "channelCapabilityMismatch":
    case "channelModeMismatch":
      return "channels";
  }
}

/**
 * /services/[slug] — one service in the operator's vocabulary: state first
 * (checklist + recommended next step), then the parts (Kunskap, Beteende,
 * Kanaler), then whether it is actually useful (Kvalitet), with the raw
 * control-plane details collapsed at the bottom for troubleshooting.
 */
export default async function ServiceDetailPage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { ability } = await authorize();
  if (!ability.can("read", "Service")) redirect("/");
  const canManage = ability.can("update", "Service");
  const canManageChannels = canManage && ability.can("manage", "ApiKey");
  // Kvalitet renders the service's own quality numbers for anyone who can read
  // the service; the drill-down links only appear when the destination page
  // would actually let the operator in.
  const canReadInsights = ability.can("read", "Insights");
  const canManageEvals = ability.can("manage", "Evaluation");
  const canReadUsage = ability.can("read", "Usage");

  const [t, tDelivery, format, overview, collectionsWithStats, integrationConnections] =
    await Promise.all([
      getTranslations("Services"),
      getTranslations("DeliveryState"),
      getFormatter(),
      loadServiceOverview(slug),
      listCollectionsWithStats(),
      listAllIntegrationConnections(),
    ]);
  if (!overview) notFound();
  const { detail, channels, sourceAttention, lifecycle, endpoints } = overview;
  const contentTags = (await listResourceTagsById("service", detail.id)).filter(
    (tag) => tag.scope === "content",
  );
  // Reads the DESTINATION back (cached, see `channel-upstream.ts`). A detached
  // MCP server upstream changes nothing about the grant, so the delivery state
  // above cannot see it — this is the other half of the answer.
  const upstream = await loadServiceChannelUpstreamCommand(await authzFromSession(), slug);
  // The vendor page behind a `surface_disabled` verdict — resolved through the
  // registry so this page never learns vendor routes.
  const surfaceSettingsHrefs: Record<string, string | null> = Object.fromEntries(
    await Promise.all(
      detail.channels
        .filter(
          (channel) =>
            channel.publicationTarget && upstream[channel.apiKeyId]?.state === "surface_disabled",
        )
        .map(async (channel) => [
          channel.apiKeyId,
          await resolveServiceSurfaceSettingsHref(channel.publicationTarget!),
        ]),
    ),
  );
  const publishIntegrations = integrationConnections
    .filter((entry) => entry.integration.serviceAdapter !== undefined)
    .map((entry) => ({
      key: entry.integration.key,
      vendorLabel: entry.integration.vendorLabel,
      hubHref: entry.integration.hubHref,
      connections: entry.connections,
      // Per-user SSO needs a vendor that brokers ID-JAG tokens AND a trusted
      // issuer configured on this deployment; without both the toggle is noise.
      perUserSsoAvailable:
        integrationEndpointAuthModes(entry.integration.key).includes("enterprise_oauth") &&
        idJagTrustedIssuer() !== null,
    }));

  // Source-mix per space (webbplatser/dataset/kurerat/push) — the crawl-only
  // sourceCount from listCollectionsWithStats undercounts, so the knowledge
  // rows render from data_source kind counts + the per-file count instead.
  const declaredIds = detail.collections.map((c) => c.collectionId);
  const [
    sourceStats,
    tabularFileCount,
    disabledSourceTypes,
    approvedVocabulary,
    runtimePolicy,
    completionModelRows,
    rerankModelRows,
    transcriptionModelRows,
  ] = await Promise.all([
    loadServiceSourceStats(declaredIds),
    countTabularFiles(declaredIds),
    listDisabledSourceTypes(),
    listVocabulary({ status: "approved" }),
    getServiceRuntimePolicyCommand(await authzFromSession(), slug),
    listCompletionModels(),
    listRerankModels(),
    listTranscriptionModels(),
  ]);

  // End-user access policy lives on the channels that HAVE verified end-users:
  // an SSO channel narrows its ceiling per identity, the others have no subject
  // to map. The binding targets are collection tags, so an instance with none
  // has nothing to bind to and the editor says so.
  const ssoChannels = channels.filter((c) => c.credentialMode === "enterprise_oauth");
  const [ssoScopes, collectionTagRows] = await Promise.all([
    Promise.all(ssoChannels.map((c) => loadApiKeyWithScope(c.apiKeyId))),
    listResourceTags(
      "collection",
      collectionsWithStats.map((c) => c.id),
    ),
  ]);
  const collectionTagOptions = [
    ...new Map(
      collectionTagRows
        .filter((row) => row.scope === "domain")
        .map((row) => [row.key, { key: row.key, label: row.label }]),
    ).values(),
  ].sort((a, b) => a.label.localeCompare(b.label, "sv"));

  // Day-two source creation and uploads remain service-scoped, while an
  // explicit selector chooses the destination when several spaces are attached.
  const knowledgeSpaces: ServiceKnowledgeFiles[] = await Promise.all(
    detail.collections.map(async (space) => {
      const [files, clearance] = await Promise.all([
        listUploadedFilesForCollection(space.slug, { limit: 200 }),
        collectionEmbeddingClearance(space.collectionId),
      ]);
      return {
        collectionId: space.collectionId,
        slug: space.slug,
        name: space.name,
        contentDefault: space.contentDefault,
        modelName: clearance?.modelName ?? null,
        modelClearance: clearance?.clearance ?? null,
        files: files.map((file) => ({
          id: file.id,
          name: file.name,
          status: file.status,
          error: file.error,
          sensitivity: file.sensitivity,
        })),
      };
    }),
  );
  const knowledgeFileCount = knowledgeSpaces.reduce(
    (total, space) => total + space.files.length,
    0,
  );

  // "Test the service" targets the actual destination: the Eneo space the
  // channel was published to (never the low-level grant tools page).
  const publishedChannel = channels.find(
    (c) => !c.grantRevoked && c.mode === "managed_integration" && c.publicationTarget !== null,
  );
  const launchTarget = publishedChannel?.publicationTarget
    ? await resolveServiceLaunchTarget(publishedChannel.publicationTarget)
    : null;

  const queryStats =
    (
      await loadServiceQueryStats([
        { serviceId: detail.id, apiKeyIds: detail.channels.map((c) => c.apiKeyId) },
      ])
    )?.get(detail.id) ?? null;
  const trackingEnabled = queryStats !== null;

  // Öppna luckor inside the service's attached spaces — the most actionable
  // quality number the system computes. Gaps are collection-owned; no spaces
  // means no reachable gaps, so the query is skipped rather than run empty.
  const openGapCount =
    declaredIds.length > 0
      ? (await listGapClusters({ status: "open", collectionIds: declaredIds })).length
      : 0;

  // The truthful "how does this service score" line: the latest completed run
  // whose arm actually exercised one of the service's channel grants (the arm
  // jsonb is the record of what ran; `originGrantId` is only an authoring hint).
  const grantRuns = await listRunsForGrants(detail.channels.map((c) => c.apiKeyId));
  const latestEvalRun = (() => {
    const hit = grantRuns.find(({ run }) => run.status === "completed" && run.summary);
    if (!hit) return null;
    return {
      runId: hit.run.id,
      setId: hit.setId,
      summary: hit.run.summary as EvalRunSummary,
      finishedAt: hit.run.finishedAt ?? hit.run.createdAt,
    };
  })();

  // Trailing-30-day serving cost across the service's channel grants, folded
  // per currency — the compact economy line under Kvalitet, linking to the
  // filtered /costs view.
  const channelCostByGrant = await grantCostMap(detail.channels.map((c) => c.apiKeyId));
  const channelCostMapByCurrency = new Map<string, number>();
  for (const amounts of channelCostByGrant.values()) {
    for (const a of amounts) {
      channelCostMapByCurrency.set(
        a.currency,
        (channelCostMapByCurrency.get(a.currency) ?? 0) + a.costTotal,
      );
    }
  }
  const channelCost = [...channelCostMapByCurrency.entries()]
    .map(([currency, costTotal]) => ({ currency, costTotal }))
    .sort((a, b) => b.costTotal - a.costTotal);

  const attachedIds = new Set(detail.collections.map((c) => c.collectionId));
  const attachable = collectionsWithStats
    .filter((c) => !attachedIds.has(c.id))
    .map((c) => ({ id: c.id, name: c.name }));
  const statsByCollection = new Map(collectionsWithStats.map((c) => [c.id, c]));
  const attentionByCollection = new Map(sourceAttention.map((s) => [s.collectionId, s.count]));

  const liveChannels = channels.filter((c) => !c.grantRevoked);
  const purposeMissing = lifecycle.recommendations.some((r) => r.kind === "purposeMissing");
  const audienceMissing = lifecycle.recommendations.some((r) => r.kind === "audienceMissing");

  // The policy as the section renders it: the DECLARED mode per axis plus what
  // it resolves to, so an inherited row can name the model it follows without
  // pretending it was pinned.
  const modelNameById = new Map(
    [...completionModelRows, ...rerankModelRows, ...transcriptionModelRows].map((m) => [
      m.id,
      m.name,
    ]),
  );
  const policyAxis = (
    axis: "completion" | "groundedness" | "rerank" | "transcription",
    effectiveId: string | null,
  ) => ({
    mode: runtimePolicy.declared[axis].mode,
    modelId: runtimePolicy.declared[axis].modelId,
    effectiveName: effectiveId ? (modelNameById.get(effectiveId) ?? null) : null,
  });
  const policyView: ServiceRuntimePolicyView = {
    completion: policyAxis("completion", runtimePolicy.resolved.completionModelId),
    groundedness: policyAxis("groundedness", runtimePolicy.resolved.groundednessModelId),
    rerank: policyAxis("rerank", runtimePolicy.resolved.rerankModelId),
    transcription: policyAxis("transcription", runtimePolicy.resolved.transcriptionModelId),
    authorityFloor: runtimePolicy.declared.authorityFloor,
    noMix: runtimePolicy.declared.noMix,
    groundednessSamplePercent: runtimePolicy.declared.groundednessSamplePercent,
    resultUi: runtimePolicy.declared.resultUi ?? false,
    overrides: runtimePolicy.overrides,
  };

  const editDialogProps = {
    slug: detail.slug,
    initialName: detail.name,
    initialPurpose: detail.purpose,
    initialAudience: detail.audience,
  } as const;

  const sections = [
    { id: "overview", label: t("detail.overviewTab") },
    { id: "knowledge", label: t("detail.knowledgeTab") },
    { id: "behavior", label: t("detail.behaviorTab") },
    { id: "policy", label: t("detail.policyTab") },
    { id: "channels", label: t("detail.channelsTab") },
    { id: "quality", label: t("detail.qualityTab") },
    { id: "technical", label: t("detail.technicalTab") },
  ];

  return (
    <div className="grid gap-8">
      <PageHeader
        className="mb-0"
        backHref="/services"
        backLabel={t("title")}
        eyebrow={t("detail.eyebrow")}
        title={
          <span className="inline-flex flex-wrap items-center gap-2.5">
            {detail.name}
            <StatusBadge tone={LIFECYCLE_TONE[lifecycle.state]}>
              {t(`detail.readiness.${lifecycle.state}`)}
            </StatusBadge>
            {lifecycle.progress.pendingDocuments > 0 ? (
              <StatusBadge tone="neutral" indicator="none">
                {t("detail.indexingChip", {
                  ready: lifecycle.progress.readyDocuments,
                  total: lifecycle.progress.readyDocuments + lifecycle.progress.pendingDocuments,
                })}
              </StatusBadge>
            ) : null}
            {detail.archivedAt ? (
              <StatusBadge tone="neutral" indicator="none">
                {t("detail.archivedBadge")}
              </StatusBadge>
            ) : null}
          </span>
        }
        subtitle={
          <span className="grid gap-1.5">
            <span className="inline-flex flex-wrap items-center gap-1.5">
              {detail.purpose ?? t("detail.meta.noPurpose")}
              {!detail.purpose && canManage ? (
                <>
                  <span aria-hidden>·</span>
                  <EditServiceDialog
                    {...editDialogProps}
                    triggerVariant="link"
                    triggerLabel={t("detail.meta.setPurpose")}
                    focusPurpose
                  />
                </>
              ) : null}
            </span>
            <span className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[12px]">
              <span className="inline-flex items-center gap-1.5">
                <Users className="size-3.5" strokeWidth={1.75} aria-hidden />
                {detail.audience ?? t("detail.meta.noAudience")}
                {!detail.audience && canManage ? (
                  <>
                    <span aria-hidden>·</span>
                    <EditServiceDialog
                      {...editDialogProps}
                      triggerVariant="link"
                      triggerLabel={t("detail.meta.setAudience")}
                      focusAudience
                    />
                  </>
                ) : null}
              </span>
              <span className="inline-flex items-center gap-1.5">
                <Clock className="size-3.5" strokeWidth={1.75} aria-hidden />
                {t("detail.meta.updated", { time: format.relativeTime(detail.updatedAt) })}
              </span>
              {/* Tags are the registry's grouping dimension (förvaltning,
                  verksamhetsområde). There is no bulk tag bar on /services, so
                  this editor is where a service gets tagged. */}
              <span className="inline-flex items-center gap-1.5">
                <Tags className="size-3.5" strokeWidth={1.75} aria-hidden />
                {contentTags.length > 0 ? (
                  <span className="inline-flex flex-wrap items-center gap-1">
                    {contentTags.map((tag) => (
                      <Badge
                        key={tag.id}
                        variant="outline"
                        className="border-tag/25 bg-tag-muted text-tag h-4 px-1.5 font-mono text-[10px] font-medium"
                      >
                        {tag.label}
                      </Badge>
                    ))}
                  </span>
                ) : (
                  <span className="text-faint">{t("detail.meta.noTags")}</span>
                )}
                {canManage ? (
                  <ResourceTagEditor
                    target={{ kind: "service", slug: detail.slug }}
                    initialTags={contentTags.map((tag) => ({ key: tag.key, label: tag.label }))}
                    compact
                  />
                ) : null}
              </span>
            </span>
          </span>
        }
        action={
          <div className="flex items-center gap-2">
            {launchTarget ? (
              <Button
                variant="outline"
                size="sm"
                nativeButton={false}
                render={<a href={launchTarget.href} target="_blank" rel="noreferrer" />}
              >
                <Play className="size-3.5" aria-hidden />
                {t(launchTarget.kind === "test" ? "detail.testService" : "detail.openDestination")}
              </Button>
            ) : null}
            {canManage ? <EditServiceDialog {...editDialogProps} /> : null}
            {canManage ? (
              <ServiceManageActions
                slug={detail.slug}
                archived={detail.archivedAt !== null}
                hasChannels={channels.length > 0}
                hasActiveChannels={liveChannels.length > 0}
              />
            ) : null}
          </div>
        }
      />

      <ServiceSectionNav sections={sections} ariaLabel={t("detail.sectionNavLabel")} />

      {detail.origin === "migrated" && detail.migrationReviewedAt === null && canManage ? (
        <MigrationReviewCard
          slug={detail.slug}
          checks={{
            purpose: Boolean(
              detail.purpose && !detail.purpose.startsWith("Importerad från åtkomsten"),
            ),
            audience: Boolean(detail.audience?.trim()),
            unambiguous: detail.channels.length === 1,
            destination:
              detail.channels.length === 1 &&
              (detail.channels[0]?.mode !== "managed_integration" ||
                detail.channels[0]?.publicationTarget !== null),
          }}
        />
      ) : null}

      {/* Översikt — the service's state in the operator's vocabulary. */}
      <section
        id="overview"
        aria-labelledby="service-overview-title"
        tabIndex={-1}
        className="grid scroll-mt-28 gap-3 outline-none"
      >
        <div className="grid gap-0.5">
          <h2 id="service-overview-title" className="text-[16px] font-semibold">
            {t("detail.overviewTitle")}
          </h2>
          <p className="text-muted-foreground text-[12px]">{t("detail.overviewLede")}</p>
        </div>
        <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(260px,340px)]">
          <ChecklistCard
            overview={overview}
            statsByCollection={statsByCollection}
            canManage={canManage}
            editDialogProps={editDialogProps}
            purposeMissing={purposeMissing}
            audienceMissing={audienceMissing}
            t={t}
            format={format}
          />
          <NextStepCard
            overview={overview}
            purposeMissing={purposeMissing}
            audienceMissing={audienceMissing}
            canManage={canManage}
            editDialogProps={editDialogProps}
            launchTarget={launchTarget}
            launchIntegrationLabel={
              publishedChannel?.publicationPresentation?.integrationLabel ?? null
            }
            t={t}
          />
        </div>
      </section>

      {/* Kunskap */}
      <section
        id="knowledge"
        aria-labelledby="service-knowledge-title"
        tabIndex={-1}
        className="grid scroll-mt-28 gap-3 outline-none"
      >
        <div className="flex items-end justify-between gap-4">
          <div className="grid gap-0.5">
            <h2 id="service-knowledge-title" className="text-[16px] font-semibold">
              {t("detail.knowledgeTitle")}
            </h2>
            <p className="text-muted-foreground text-[12px]">{t("detail.knowledgeLede")}</p>
          </div>
          {canManage ? (
            <AddServiceCollectionDialog slug={detail.slug} available={attachable} />
          ) : null}
        </div>
        {detail.collections.length === 0 ? (
          <Card className="px-5 py-6">
            <EmptyState
              size="sm"
              icon={<Library className="size-4" strokeWidth={1.75} aria-hidden />}
              title={t("detail.noKnowledgeTitle")}
              description={t("detail.noKnowledgeBody")}
            />
          </Card>
        ) : (
          <Card padding="none" className="divide-border-subtle grid divide-y">
            {detail.collections.map((c) => {
              const attention = attentionByCollection.get(c.collectionId) ?? 0;
              const stats = statsByCollection.get(c.collectionId);
              const mix = sourceMixParts(
                sourceStats.byCollection.get(c.collectionId),
                stats?.fileCount ?? 0,
                t,
              );
              const subParts = [
                mix.length > 0 ? mix.join(" · ") : t("detail.knowledgeMeta.noSourcesYet"),
                stats?.lastCrawlStartedAt
                  ? t("detail.knowledgeMeta.synced", {
                      time: format.relativeTime(stats.lastCrawlStartedAt),
                    })
                  : null,
                attention === 0 ? t("detail.knowledgeMeta.noProblems") : null,
              ].filter(Boolean);
              return (
                <div
                  key={c.collectionId}
                  className="flex items-center justify-between gap-4 px-5 py-3.5"
                >
                  <div className="flex min-w-0 items-center gap-3.5">
                    <div className="bg-surface-2 border-border-subtle flex size-9 shrink-0 items-center justify-center rounded-lg border">
                      <Library
                        className="text-muted-foreground size-4"
                        strokeWidth={1.75}
                        aria-hidden
                      />
                    </div>
                    <div className="grid min-w-0 gap-0.5">
                      <span className="flex min-w-0 flex-wrap items-center gap-2">
                        <span className="truncate text-[14px] font-medium">{c.name}</span>
                        {c.contentDefault ? (
                          <Badge variant="soft">{t("detail.contentDefaultBadge")}</Badge>
                        ) : null}
                      </span>
                      <span className="text-muted-foreground truncate font-mono text-[11px]">
                        {subParts.join(" · ")}
                        {attention > 0 ? (
                          <span className="text-warning">
                            {subParts.length > 0 ? " · " : ""}
                            {t("detail.knowledgeMeta.needsAction", { count: attention })}
                          </span>
                        ) : null}
                      </span>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <Link
                      href={`/collections/${c.slug}`}
                      className="text-brand inline-flex items-center gap-1 text-[12px] font-medium underline-offset-4 hover:underline"
                    >
                      {t("detail.openCollection")}
                      <ArrowRight className="size-3.5" aria-hidden />
                    </Link>
                    {canManage ? (
                      <CollectionRowMenu
                        slug={detail.slug}
                        collectionId={c.collectionId}
                        collectionName={c.name}
                      />
                    ) : null}
                  </div>
                </div>
              );
            })}
            <div className="text-muted-foreground bg-surface-2/50 flex items-center gap-2 px-5 py-2.5 text-[12px]">
              <RefreshCw className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
              {t("detail.knowledgeSyncNote")}
            </div>
          </Card>
        )}
        {canManage && detail.collections.length > 0 ? (
          <ServiceKnowledgeSlice
            slug={detail.slug}
            knowledgeTags={detail.knowledgeTags}
            options={approvedVocabulary.map((v) => ({ key: v.key, label: v.label }))}
            collectionIds={declaredIds}
          />
        ) : null}
        {canManage && knowledgeSpaces.length > 0 ? (
          <ServiceKnowledgeSourceOptions
            service={detail.slug}
            spaces={knowledgeSpaces}
            disabledSourceTypes={disabledSourceTypes}
          />
        ) : null}
        {canManage && knowledgeSpaces.length > 0 ? (
          // Open by default either way: empty, the uploader is the call to
          // action; populated, the file list under it is what the operator came
          // to check (status, failures, retries). The toggle stays for tucking
          // it away on a long page.
          <Collapsible defaultOpen>
            <Card padding="none" className="overflow-hidden">
              <CollapsibleTrigger className="hover:bg-surface-2/60 flex w-full items-center justify-between gap-4 px-5 py-3.5 transition-colors [&[data-panel-open]>span>svg.chevron]:rotate-180">
                <span className="text-foreground flex items-center gap-2 font-mono text-[10.5px] tracking-[0.08em] uppercase">
                  <FileText className="size-4" strokeWidth={1.75} aria-hidden />
                  {t("detail.uploadCollapsedTitle")}
                </span>
                <span className="text-muted-foreground flex items-center gap-2 font-mono text-[10.5px] tracking-[0.08em] uppercase">
                  {knowledgeFileCount > 0 ? (
                    <span className="hidden sm:inline">
                      {t("detail.uploadCollapsedCount", { count: knowledgeFileCount })}
                    </span>
                  ) : null}
                  <ChevronDown className="chevron size-4 transition-transform" aria-hidden />
                </span>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <div className="border-border-subtle border-t px-5 py-4">
                  <ServiceUploadPanel
                    service={detail.slug}
                    knowledge={knowledgeSpaces}
                    variant="bare"
                  />
                </div>
              </CollapsibleContent>
            </Card>
          </Collapsible>
        ) : null}
      </section>

      {/* Beteende */}
      <section
        id="behavior"
        aria-labelledby="service-behavior-title"
        tabIndex={-1}
        className="grid scroll-mt-28 gap-3 outline-none"
      >
        <div className="grid gap-0.5">
          <h2 id="service-behavior-title" className="text-[16px] font-semibold">
            {t("detail.behaviorTitle")}
          </h2>
          <p className="text-muted-foreground text-[12px]">{t("detail.behaviorLede")}</p>
        </div>
        <DatasetCapabilityHint
          slug={detail.slug}
          capabilities={detail.capabilityScope}
          count={(sourceStats.byKind.dataset ?? 0) + tabularFileCount}
          disabled={!canManage}
        />
        <Card padding="none" className="grid">
          <ServiceBehaviorSwitches
            slug={detail.slug}
            capabilities={detail.capabilityScope}
            publicChannelLive={liveChannels.some((c) => c.credentialMode === "none")}
            disabled={!canManage}
          />
          <div className="text-muted-foreground bg-surface-2/50 border-border-subtle flex items-center gap-2 border-t px-5 py-2.5 text-[12px]">
            <RefreshCw className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
            {t("detail.behaviorSyncNote")}
          </div>
        </Card>
      </section>

      {/* Modeller och sökpolicy — medvetet hopfälld: standardvärdena är rätt
          svar för nästan varje tjänst, och byggaren frågar aldrig om det här. */}
      <section
        id="policy"
        aria-label={t("detail.policyTab")}
        tabIndex={-1}
        className="scroll-mt-28 outline-none"
      >
        <ServiceRuntimePolicySection
          slug={detail.slug}
          policy={policyView}
          capabilities={detail.capabilityScope}
          completionModels={completionModelRows.map((m) => ({ id: m.id, name: m.name }))}
          rerankModels={rerankModelRows.map((m) => ({ id: m.id, name: m.name }))}
          transcriptionModels={transcriptionModelRows.map((m) => ({ id: m.id, name: m.name }))}
          hasLiveChannels={liveChannels.length > 0}
          disabled={!canManage}
        />
      </section>

      {/* Åtkomstpolicy per SSO-kanal — kommandot bakom den här editorn hoppar
          avsiktligt över ägarskapsgrinden, men hade ingen operatörsyta alls
          innan: sidan den bodde på är borttagen. */}
      {ssoChannels.length > 0 && canManageChannels ? (
        <section
          id="access-policy"
          aria-label={t("accessPolicy.sectionLabel")}
          tabIndex={-1}
          className="grid scroll-mt-28 gap-3 outline-none"
        >
          {ssoChannels.map((channel, index) => {
            const scope = ssoScopes[index];
            if (!scope) return null;
            return (
              <ServiceAccessPolicy
                key={channel.id}
                apiKeyId={channel.apiKeyId}
                channelLabel={channel.label}
                bindings={scope.bindings.map((b) => ({
                  claimType: b.claimType,
                  claimValue: b.claimValue,
                  tagKey: b.tagKey,
                }))}
                unmappedUserAccess={scope.unmappedUserAccess}
                tagKeyOptions={collectionTagOptions}
                disabled={!canManage}
              />
            );
          })}
        </section>
      ) : null}

      {/* Kanaler */}
      <section
        id="channels"
        aria-labelledby="service-channels-title"
        tabIndex={-1}
        className="grid scroll-mt-28 gap-3 outline-none"
      >
        <div className="flex items-end justify-between gap-4">
          <div className="grid gap-0.5">
            <h2 id="service-channels-title" className="text-[16px] font-semibold">
              {t("detail.channelsTitle")}
            </h2>
            <p className="text-muted-foreground text-[12px]">{t("detail.channelsLede")}</p>
          </div>
          {canManageChannels ? (
            <div className="flex items-center gap-2">
              <PublishChannelDialog
                slug={detail.slug}
                serviceName={detail.name}
                integrations={publishIntegrations}
                capabilities={detail.capabilityScope}
              />
            </div>
          ) : null}
        </div>
        {channels.length === 0 ? (
          <Card className="px-5 py-6">
            <EmptyState
              size="sm"
              icon={<MessagesSquare className="size-4" strokeWidth={1.75} aria-hidden />}
              title={t("detail.noChannelsTitle")}
              description={t("detail.noChannelsBody")}
              primaryAction={
                canManageChannels ? (
                  <PublishChannelDialog
                    slug={detail.slug}
                    serviceName={detail.name}
                    integrations={publishIntegrations}
                    capabilities={detail.capabilityScope}
                  />
                ) : undefined
              }
              secondaryAction={
                canManageChannels ? (
                  <Link
                    href={`/integrations?next=${encodeURIComponent(`/services/${detail.slug}`)}`}
                    className="text-brand inline-flex items-center gap-1 text-[13px] font-medium underline-offset-4 hover:underline"
                  >
                    {t("detail.noChannelsCta")}
                    <ArrowRight className="size-3.5" aria-hidden />
                  </Link>
                ) : undefined
              }
            />
          </Card>
        ) : (
          <Card padding="none" className="divide-border-subtle grid divide-y">
            {channels.map((channel) => {
              // A personal-chat publication has no vendor-named destination:
              // the stored label is a stable token, so the path shows the
              // translated "all users" under the "personal assistant" role.
              const surfaceKind =
                channel.publicationTarget?.type === "eneo"
                  ? channel.publicationTarget.surface?.kind
                  : undefined;
              const presentation =
                channel.publicationPresentation && surfaceKind === "personal_chat"
                  ? {
                      ...channel.publicationPresentation,
                      destinationLabel: t("detail.personalChatName"),
                      surfaceLabel: undefined,
                    }
                  : channel.publicationPresentation;
              const customLabel = channelCustomLabel(
                channel.label,
                channel.publicationPresentation,
              );
              const roles = presentation
                ? channelRoleLabels(channel.publicationTarget?.type, t, surfaceKind)
                : undefined;
              // Progressive disclosure of the reach list: the common case (one
              // space, one assistant, everything wired) keeps the compact typed
              // path; the tree appears only when reach diverges from trivial —
              // several surfaces, a detach, or a discovered side-attachment.
              const reach = channel.enablements;
              const reachSpaces = reach.filter((row) => row.kind === "space");
              const reachAssistants = reach.filter((row) => row.kind === "assistant");
              const reachDuplicates = reach.filter((row) => row.kind === "server_duplicate");
              const reachPersonal = reach.filter((row) => row.kind === "personal_chat");
              const reachDiverged =
                reach.length > 0 &&
                (reachSpaces.length > 1 ||
                  reachAssistants.length > 1 ||
                  reachDuplicates.length > 0 ||
                  (reachPersonal.length > 0 && reachSpaces.length > 0) ||
                  reach.some((row) => !row.wired || row.origin !== "ladan"));
              return (
                <div key={channel.id} className="grid gap-1 px-5 py-4">
                  <div className="flex items-start justify-between gap-4">
                    <div className="flex min-w-0 items-center gap-3.5">
                      <div className="bg-surface-2 border-border-subtle flex size-9 shrink-0 items-center justify-center rounded-lg border">
                        <ChannelIcon channel={channel.channel} mode={channel.mode} />
                      </div>
                      <div className="grid min-w-0 gap-1">
                        <div className="flex flex-wrap items-start gap-2">
                          {/* The destination is the channel's identity — which
                              space and assistant it lands in is what tells two
                              channels apart, so it carries the title, with the
                              role noun under each arbitrary name. A custom
                              (MCP-set) label keeps the title and the path moves
                              to its own line right below. */}
                          {reachDiverged ? (
                            // With several surfaces the channel's identity is
                            // the CONNECTION — one registration, one key; the
                            // reach list below carries the where.
                            <span className="text-[14px] font-medium tracking-[-0.005em]">
                              {customLabel ?? presentation?.integrationLabel ?? channel.label}
                            </span>
                          ) : presentation && !customLabel ? (
                            <ChannelDestinationPath
                              presentation={presentation}
                              roles={roles}
                              className="min-w-0 text-[14px] font-medium tracking-[-0.005em]"
                            />
                          ) : (
                            <span className="text-[14px] font-medium tracking-[-0.005em]">
                              {channel.label}
                            </span>
                          )}
                          {channel.grantRevoked ? (
                            <StatusBadge tone="negative">{t("detail.revokedBadge")}</StatusBadge>
                          ) : channel.channel?.type === "mcp" ? (
                            <StatusBadge tone="positive">{t("state.inUse")}</StatusBadge>
                          ) : channel.deliveryState ? (
                            <StatusBadge
                              tone={
                                channel.deliveryState === "active"
                                  ? "positive"
                                  : channel.deliveryState === "outOfSync"
                                    ? "warning"
                                    : "neutral"
                              }
                            >
                              {tDelivery(channel.deliveryState)}
                            </StatusBadge>
                          ) : null}
                          <span className="border-border-subtle bg-surface-2 text-muted-foreground inline-flex items-center rounded-sm border px-1.5 py-0.5 font-mono text-[10.5px] tracking-[0.08em] uppercase">
                            {t(`mode.short.${channel.mode}`)}
                          </span>
                          {channel.unrestricted && !channel.grantRevoked ? (
                            <StatusBadge tone="warning">{t("unrestricted")}</StatusBadge>
                          ) : null}
                        </div>
                        {!reachDiverged && presentation && customLabel ? (
                          <ChannelDestinationPath
                            presentation={presentation}
                            roles={roles}
                            className="text-[13px] font-medium"
                          />
                        ) : null}
                        {/* One channel-specific meta line. Service-wide facts
                            (functions, policy) live in Beteende and the section
                            lede — repeating them on every row buries what
                            actually differs between channels. Composed once so
                            `title` carries the full text when it truncates. */}
                        {(() => {
                          const meta = channelLine(channel.channel, t, channel.mode);
                          return (
                            <p className="text-muted-foreground truncate text-[12px]" title={meta}>
                              {meta}
                            </p>
                          );
                        })()}
                        {/* The reach tree: every surface the one registration
                            is enabled on, each with its own wiring verdict.
                            Spaces group their assistants; discovered rows sit
                            in the same list — an unrecorded attachment is just
                            reach Ladan did not put there yet. */}
                        {reachDiverged ? (
                          <div className="grid gap-1 pt-1">
                            <span className="text-muted-foreground font-mono text-[10.5px] tracking-[0.08em] uppercase">
                              {t("detail.upstream.enabledOn")}
                            </span>
                            <ul className="grid gap-0.5">
                              {reachSpaces.map((space) => (
                                <li key={space.id} className="grid gap-0.5">
                                  <ReachRow row={space} roleLabel={roles?.destination} t={t} />
                                  {reachAssistants
                                    .filter((a) => a.parentRef === space.targetRef)
                                    .map((assistant) => (
                                      <div key={assistant.id} className="pl-4">
                                        <ReachRow
                                          row={assistant}
                                          roleLabel={roles?.surface}
                                          t={t}
                                        />
                                      </div>
                                    ))}
                                </li>
                              ))}
                              {reachAssistants
                                .filter(
                                  (a) => !reachSpaces.some((s) => s.targetRef === a.parentRef),
                                )
                                .map((assistant) => (
                                  <li key={assistant.id}>
                                    <ReachRow row={assistant} roleLabel={roles?.surface} t={t} />
                                  </li>
                                ))}
                              {reachPersonal.map((personal) => (
                                <li key={personal.id}>
                                  <ReachRow
                                    row={personal}
                                    name={t("detail.personalChatName")}
                                    roleLabel={t("detail.destinationRole.personalChat")}
                                    t={t}
                                  />
                                </li>
                              ))}
                              {reachDuplicates.map((duplicate) => (
                                <li key={duplicate.id}>
                                  <ReachRow
                                    row={duplicate}
                                    roleLabel={t("detail.upstream.extraKind.server_duplicate")}
                                    t={t}
                                  />
                                </li>
                              ))}
                            </ul>
                          </div>
                        ) : null}
                        {/* The destination's own answer, beside what Ladan
                            believes. Only for a channel that HAS a destination —
                            a direct-MCP channel serves its own runtime endpoint
                            and has nothing upstream to lose. */}
                        {channel.publicationTarget &&
                        canManageChannels &&
                        upstream[channel.apiKeyId]
                          ? (() => {
                              const status = upstream[channel.apiKeyId]!;
                              return (
                                <div className="pt-1.5">
                                  <ChannelUpstreamRow
                                    slug={detail.slug}
                                    apiKeyId={channel.apiKeyId}
                                    state={status.state}
                                    detail={status.detail}
                                    checkedAt={status.checkedAt?.toISOString() ?? null}
                                    canSync={!channel.grantRevoked}
                                    sweep={status.sweep}
                                    discovered={reach
                                      .filter((row) => row.origin === "discovered")
                                      .map((row) => ({
                                        id: row.id,
                                        name: row.name,
                                        kind: row.kind,
                                      }))}
                                    settingsHref={integrationHubHref(
                                      channel.publicationTarget!.type,
                                    )}
                                    surfaceSettingsHref={
                                      surfaceSettingsHrefs[channel.apiKeyId] ?? null
                                    }
                                  />
                                </div>
                              );
                            })()
                          : null}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {/* Drift gets the same button as a failed push, because it
                          is the same fix: re-push the recorded destination. An
                          "Out of sync" badge with no action next to it leaves
                          the operator with a problem and no verb. */}
                      {(channel.lastOperationError || channel.deliveryState === "outOfSync") &&
                      !channel.grantRevoked &&
                      canManageChannels ? (
                        <RetryPublicationButton slug={detail.slug} apiKeyId={channel.apiKeyId} />
                      ) : null}
                      {/* Every channel is testable, including the direct and
                          public ones that have no destination to "open" — those
                          had no way to check anything at all before. */}
                      {/* Dialogs and confirms name the channel by its
                          destination path — with several channels the label
                          alone ("Eneo · test") cannot say WHICH one a
                          destructive confirm is about to unpublish. */}
                      {canManageChannels && !channel.grantRevoked ? (
                        <ServiceChannelTest
                          serviceSlug={detail.slug}
                          apiKeyId={channel.apiKeyId}
                          channelLabel={channelDisplayName(channel.label, presentation)}
                        />
                      ) : null}
                      {canManageChannels ? (
                        <ChannelRowMenu
                          slug={detail.slug}
                          apiKeyId={channel.apiKeyId}
                          channelLabel={channelDisplayName(channel.label, presentation)}
                          mode={channel.mode}
                          active={!channel.grantRevoked}
                          endpoints={endpoints}
                        />
                      ) : null}
                    </div>
                  </div>
                  {channel.lastOperationError ? (
                    <div className="border-warning/30 bg-warning-muted/50 mt-1 flex items-start gap-2 rounded-md border px-3 py-2 text-[12px] leading-relaxed">
                      <CircleAlert className="text-warning mt-0.5 size-3.5 shrink-0" aria-hidden />
                      <span className="min-w-0">
                        {t("detail.publishErrorLine", { error: channel.lastOperationError })}
                      </span>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </Card>
        )}
      </section>

      {/* Kvalitet */}
      <section
        id="quality"
        aria-labelledby="service-quality-title"
        tabIndex={-1}
        className="grid scroll-mt-28 gap-3 outline-none"
      >
        <div className="grid gap-0.5">
          <h2 id="service-quality-title" className="text-[16px] font-semibold">
            {t("detail.qualityTitle")}
          </h2>
          <p className="text-muted-foreground text-[12px]">{t("detail.qualityLede")}</p>
        </div>
        <QualityStrip
          overview={overview}
          stats={queryStats}
          trackingEnabled={trackingEnabled}
          statsByCollection={statsByCollection}
          openGapCount={openGapCount}
          serviceSlug={detail.slug}
          canReadInsights={canReadInsights}
          canManageEvals={canManageEvals}
          t={t}
          format={format}
        />
        {liveChannels.length > 0 ? (
          <p className="text-muted-foreground text-[12px]">
            {latestEvalRun ? (
              <>
                {t("detail.quality.evalLastLabel")}{" "}
                {canManageEvals ? (
                  <Link
                    href={`/evaluations/${latestEvalRun.setId}/runs/${latestEvalRun.runId}`}
                    className="text-brand font-medium underline-offset-4 hover:underline"
                  >
                    {evalHeadlineMetric(latestEvalRun.summary, t, format)}
                  </Link>
                ) : (
                  <span className="text-foreground font-medium">
                    {evalHeadlineMetric(latestEvalRun.summary, t, format)}
                  </span>
                )}{" "}
                · {format.relativeTime(latestEvalRun.finishedAt)}
              </>
            ) : (
              <>
                {t("detail.quality.evalNever")}
                {canManageEvals ? (
                  <>
                    {" · "}
                    <Link
                      href={`/evaluations?service=${detail.slug}&new=1`}
                      className="text-brand font-medium underline-offset-4 hover:underline"
                    >
                      {t("detail.quality.evalCreate")}
                    </Link>
                  </>
                ) : null}
              </>
            )}
          </p>
        ) : null}
        {channelCost.length > 0 && canReadUsage ? (
          <p className="text-muted-foreground text-[12px]">
            {t("detail.economySummary")}{" "}
            <span className="text-foreground font-mono tabular-nums">
              <CostAmounts amounts={channelCost} formatter={format} inline />
            </span>
          </p>
        ) : null}
        <div className="flex flex-wrap gap-x-5 gap-y-1.5">
          {canReadInsights ? (
            <Link
              href={`/insights/queries?service=${detail.slug}`}
              className="text-brand inline-flex items-center gap-1 text-[12px] font-medium underline-offset-4 hover:underline"
            >
              {t("detail.technicalInsights")}
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          ) : null}
          {canReadUsage ? (
            <Link
              href={`/costs?service=${detail.slug}`}
              className="text-brand inline-flex items-center gap-1 text-[12px] font-medium underline-offset-4 hover:underline"
            >
              {t("detail.economyLink")}
              <ArrowRight className="size-3.5" aria-hidden />
            </Link>
          ) : null}
        </div>
      </section>

      {/* Tekniskt — the control-plane escape hatch, collapsed by default. */}
      <section
        id="technical"
        aria-label={t("detail.technicalTab")}
        tabIndex={-1}
        className="scroll-mt-28 outline-none"
      >
        <Collapsible>
          <Card padding="none" className="overflow-hidden">
            <CollapsibleTrigger className="hover:bg-surface-2/60 flex w-full items-center justify-between gap-4 px-5 py-3.5 transition-colors [&[data-panel-open]>span>svg.chevron]:rotate-180">
              <span className="text-foreground flex items-center gap-2 font-mono text-[10.5px] tracking-[0.08em] uppercase">
                <CodeXml className="size-4" strokeWidth={1.75} aria-hidden />
                {t("detail.technicalTitle")}
              </span>
              <span className="text-muted-foreground flex items-center gap-2 font-mono text-[10.5px] tracking-[0.08em] uppercase">
                <span className="hidden sm:inline">{t("detail.technicalHint")}</span>
                <ChevronDown className="chevron size-4 transition-transform" aria-hidden />
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="divide-border-subtle border-border-subtle grid divide-y border-t">
                {channels.map((channel) => (
                  <div
                    key={channel.id}
                    className="flex items-center justify-between gap-4 px-5 py-3"
                  >
                    <span className="text-muted-foreground font-mono text-[11px]">
                      {t("detail.technicalAccessLabel")}
                    </span>
                    <span className="flex min-w-0 items-center gap-2 font-mono text-[11px]">
                      <span className="truncate">{channel.grantName}</span>
                      <span className="text-muted-foreground shrink-0">
                        · {t("detail.technicalGeneratedByService")}
                      </span>
                    </span>
                  </div>
                ))}
                {endpoints.map((endpoint) => (
                  <div key={endpoint.slug} className="px-5 py-3">
                    <CopyRow
                      label={t("detail.technicalEndpointLabel")}
                      value={endpoint.mcpUrl}
                      copyAria={t("detail.copyEndpointAria", { name: endpoint.name })}
                    />
                  </div>
                ))}
                <div className="flex flex-wrap gap-x-5 gap-y-1.5 px-5 py-3">
                  {(
                    [
                      ["/services/matrix", "technicalGrants"],
                      ["/integrations", "technicalIntegrations"],
                    ] as const
                  ).map(([href, key]) => (
                    <Link
                      key={href}
                      href={href}
                      className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-[12px] underline-offset-4 hover:underline"
                    >
                      {t(`detail.${key}`)}
                      <ArrowRight className="size-3" aria-hidden />
                    </Link>
                  ))}
                </div>
                <div className="text-muted-foreground bg-surface-2/50 flex items-center gap-2 px-5 py-2.5 text-[12px]">
                  <RefreshCw className="size-3.5 shrink-0" strokeWidth={1.75} aria-hidden />
                  {t("detail.technicalFootnote")}
                </div>
              </div>
            </CollapsibleContent>
          </Card>
        </Collapsible>
      </section>
    </div>
  );
}

/**
 * The readiness checklist: three requirements + the non-blocking purpose and
 * audience recommendations. Every `ServiceReadinessIssue` surfaces under
 * exactly one row (see `rowForIssue`), so nothing the old issue list showed
 * can get lost.
 */
function ChecklistCard({
  overview,
  statsByCollection,
  canManage,
  editDialogProps,
  purposeMissing,
  audienceMissing,
  t,
  format,
}: {
  overview: ServiceOverview;
  statsByCollection: Map<string, { sourceCount: number; lastCrawlStartedAt: Date | null }>;
  canManage: boolean;
  editDialogProps: React.ComponentProps<typeof EditServiceDialog>;
  purposeMissing: boolean;
  audienceMissing: boolean;
  t: ServicesT;
  format: Formatter;
}) {
  const { detail, channels, lifecycle } = overview;
  const knowledgeIssues = lifecycle.issues.filter((i) => rowForIssue(i.kind) === "knowledge");
  const channelIssues = lifecycle.issues.filter((i) => rowForIssue(i.kind) === "channels");
  const knowledgeOk = knowledgeIssues.length === 0;
  const channelsOk = channelIssues.length === 0;
  // Behaviour is met when the service may actually do something. Previously
  // hardcoded `true`, which made "2 av 3 krav" unable to drop below 1 and left
  // a checklist row that could never fail — padding, not a check.
  const behaviorOk = enabledGroups(detail.capabilityScope).length > 0;
  const met = [knowledgeOk, behaviorOk, channelsOk].filter(Boolean).length;

  const lastSync = detail.collections.reduce<Date | null>((latest, c) => {
    const at = statsByCollection.get(c.collectionId)?.lastCrawlStartedAt ?? null;
    return at && (!latest || at > latest) ? at : latest;
  }, null);
  // A collectionless service (file analysis, open data) satisfies the knowledge
  // requirement by NEEDING none — saying "Kunskap kopplad" there would claim an
  // attachment that does not exist. The row states the actual input path instead.
  const knowledgeNotNeeded = knowledgeOk && detail.collections.length === 0;
  const inputPaths = resolveInputPaths(detail.capabilityScope, detail.collections.length).paths;
  const knowledgePathVariant =
    inputPaths.includes("ephemeral") && inputPaths.includes("external")
      ? "both"
      : inputPaths.includes("ephemeral")
        ? "ephemeral"
        : inputPaths.includes("external")
          ? "external"
          : "none";
  const knowledgeSub = knowledgeNotNeeded
    ? t("detail.checklist.knowledgeNotNeededSub", { path: knowledgePathVariant })
    : [
        detail.collections.map((c) => c.name).join(", "),
        lastSync ? t("detail.checklist.synced", { time: format.relativeTime(lastSync) }) : null,
        t("detail.checklist.noSourceProblems"),
      ]
        .filter(Boolean)
        .join(" · ");

  const behaviorGroups = format.list(
    enabledGroups(detail.capabilityScope).map((group) => t(`detail.behavior.group.${group}`)),
    { type: "conjunction" },
  );

  const liveChannels = channels.filter((c) => !c.grantRevoked);

  return (
    <Card padding="none" className="grid">
      <div className="border-border-subtle flex items-center justify-between gap-4 border-b px-5 py-3">
        <span className="flex items-center gap-2 font-mono text-[10.5px] tracking-[0.08em] uppercase">
          <ShieldCheck
            className={
              lifecycle.state === "ready" ? "text-success size-4" : "text-muted-foreground size-4"
            }
            strokeWidth={1.75}
            aria-hidden
          />
          {t(`detail.checklist.header.${lifecycle.state}`)}
        </span>
        <span className="text-muted-foreground font-mono text-[10.5px] tracking-[0.08em] uppercase">
          {t("detail.checklist.metCount", { met, total: 3 })}
        </span>
      </div>
      <div className="divide-border-subtle grid divide-y">
        <ChecklistRow
          ok={knowledgeOk}
          title={
            knowledgeNotNeeded
              ? t("detail.checklist.knowledgeNotNeededTitle")
              : t("detail.checklist.knowledgeTitle")
          }
          sub={knowledgeOk ? knowledgeSub : undefined}
          issues={knowledgeIssues}
          detail={detail}
          t={t}
        />
        <ChecklistRow
          ok={behaviorOk}
          title={t("detail.checklist.behaviorTitle")}
          sub={t("detail.checklist.behaviorSub", { groups: behaviorGroups })}
          issues={[]}
          detail={detail}
          t={t}
        />
        <ChecklistRow
          ok={channelsOk}
          title={t("detail.checklist.channelsTitle", { count: liveChannels.length })}
          sub={
            channelsOk
              ? liveChannels
                  .map(
                    (c) =>
                      `${channelDisplayName(c.label, c.publicationPresentation)} · ${t(`mode.${c.mode}`)} · ${t("detail.followsPolicy")}`,
                  )
                  .join("\n")
              : undefined
          }
          issues={channelIssues}
          detail={detail}
          t={t}
        />
        {purposeMissing ? (
          <RecommendationRow
            title={t("detail.checklist.purposeTitle")}
            sub={t("detail.checklist.purposeSub")}
            action={
              canManage ? (
                <EditServiceDialog
                  {...editDialogProps}
                  triggerVariant="link"
                  triggerLabel={t("detail.checklist.purposeAction")}
                  focusPurpose
                />
              ) : null
            }
          />
        ) : null}
        {audienceMissing ? (
          <RecommendationRow
            title={t("detail.checklist.audienceTitle")}
            sub={t("detail.checklist.audienceSub")}
            action={
              canManage ? (
                <EditServiceDialog
                  {...editDialogProps}
                  triggerVariant="link"
                  triggerLabel={t("detail.checklist.audienceAction")}
                  focusAudience
                />
              ) : null
            }
          />
        ) : null}
      </div>
    </Card>
  );
}

/** A non-blocking recommendation row under the requirements — nudge, not gate. */
function RecommendationRow({
  title,
  sub,
  action,
}: {
  title: string;
  sub: string;
  action: React.ReactNode;
}) {
  return (
    <div className="flex items-start justify-between gap-4 px-5 py-3.5">
      <div className="flex min-w-0 items-start gap-3">
        <span
          aria-hidden
          className="bg-brand-muted text-brand mt-0.5 grid size-5 shrink-0 place-items-center rounded-full"
        >
          <ArrowRight className="size-3" />
        </span>
        <div className="grid gap-0.5">
          <span className="text-[14px] font-medium">{title}</span>
          <span className="text-muted-foreground text-[12px] leading-relaxed">{sub}</span>
        </div>
      </div>
      {action ? (
        <span className="text-brand shrink-0 text-[12px] font-medium">{action}</span>
      ) : null}
    </div>
  );
}

function ChecklistRow({
  ok,
  title,
  sub,
  issues,
  detail,
  t,
}: {
  ok: boolean;
  title: string;
  sub?: string;
  issues: ServiceLifecycleIssue[];
  detail: ServiceOverview["detail"];
  t: ServicesT;
}) {
  return (
    <div className="grid gap-1.5 px-5 py-3.5">
      <div className="flex items-start gap-3">
        <span
          aria-hidden
          className={
            ok
              ? "bg-success-muted text-success mt-0.5 grid size-5 shrink-0 place-items-center rounded-full"
              : "bg-warning-muted text-warning mt-0.5 grid size-5 shrink-0 place-items-center rounded-full"
          }
        >
          {ok ? <Check className="size-3" strokeWidth={3} /> : <CircleAlert className="size-3.5" />}
        </span>
        <div className="grid min-w-0 gap-0.5">
          <span className="text-[14px] font-medium">
            {title}
            {/* The tick vs. alert glyph is the only visual carrier of met/unmet;
                without this a screen reader hears both rows identically. */}
            <span className="sr-only">
              {" — "}
              {ok ? t("detail.checklist.stateMet") : t("detail.checklist.stateUnmet")}
            </span>
          </span>
          {ok && sub ? (
            <span className="text-muted-foreground text-[12px] leading-relaxed whitespace-pre-line">
              {sub}
            </span>
          ) : null}
        </div>
      </div>
      {!ok
        ? issues.map((issue, i) => {
            const content = issueContent(issue, detail, t);
            return (
              <div
                key={i}
                className="flex items-center justify-between gap-4 pl-8 text-[12px] leading-relaxed"
              >
                <span className="text-muted-foreground min-w-0">{content.text}</span>
                {content.href ? (
                  <Link
                    href={content.href}
                    className="text-brand inline-flex shrink-0 items-center gap-1 font-medium underline-offset-4 hover:underline"
                  >
                    {content.linkLabel}
                    <ArrowRight className="size-3" aria-hidden />
                  </Link>
                ) : null}
              </div>
            );
          })
        : null}
    </div>
  );
}

/**
 * One recommended action, by priority: a blocking hole > the worst drift >
 * the purpose recommendation > the audience recommendation > (all good) try
 * the service in the playground. Always rendered so the overview always
 * answers "what should I do next?".
 */
function NextStepCard({
  overview,
  purposeMissing,
  audienceMissing,
  canManage,
  editDialogProps,
  launchTarget,
  launchIntegrationLabel,
  t,
}: {
  overview: ServiceOverview;
  purposeMissing: boolean;
  audienceMissing: boolean;
  canManage: boolean;
  editDialogProps: React.ComponentProps<typeof EditServiceDialog>;
  launchTarget: Awaited<ReturnType<typeof resolveServiceLaunchTarget>>;
  launchIntegrationLabel: string | null;
  t: ServicesT;
}) {
  const { detail, lifecycle } = overview;
  const top = topIssue(lifecycle.issues);

  let title: string;
  let body: string;
  let cta: React.ReactNode = null;

  if (top?.kind === "noKnowledge") {
    title = t("detail.nextStep.noKnowledgeTitle");
    body = t("detail.nextStep.noKnowledgeBody");
    cta = <NextStepLink href="#knowledge" label={t("detail.nextStep.noKnowledgeCta")} />;
  } else if (top?.kind === "channelOperationFailed") {
    title = t("detail.nextStep.publishFailedTitle");
    body = t("detail.nextStep.publishFailedBody", { label: top.channelLabel });
    cta = <NextStepLink href="#channels" label={t("detail.nextStep.publishFailedCta")} />;
  } else if (top?.kind === "noChannel") {
    title = t("detail.nextStep.noChannelTitle");
    body = t("detail.nextStep.noChannelBody");
    cta = <NextStepLink href="#channels" label={t("detail.nextStep.noChannelCta")} />;
  } else if (top) {
    const content = issueContent(top, detail, t);
    title = t("detail.nextStep.fixIssueTitle");
    body = content.text;
    cta = content.href ? <NextStepLink href={content.href} label={content.linkLabel} /> : null;
  } else if (purposeMissing) {
    title = t("detail.nextStep.purposeTitle");
    body = t("detail.nextStep.purposeBody");
    cta = canManage ? (
      <EditServiceDialog
        {...editDialogProps}
        triggerVariant="outline"
        triggerLabel={t("detail.nextStep.purposeCta")}
        focusPurpose
      />
    ) : null;
  } else if (audienceMissing) {
    title = t("detail.nextStep.audienceTitle");
    body = t("detail.nextStep.audienceBody");
    cta = canManage ? (
      <EditServiceDialog
        {...editDialogProps}
        triggerVariant="outline"
        triggerLabel={t("detail.nextStep.audienceCta")}
        focusAudience
      />
    ) : null;
  } else {
    const isTest = launchTarget?.kind === "test";
    const isSpace = launchTarget?.kind === "open-space";
    title = isTest
      ? t("detail.nextStep.testTitle")
      : isSpace
        ? t("detail.nextStep.openSpaceTitle")
        : t("detail.nextStep.readyTitle");
    body = isTest
      ? t("detail.nextStep.testBody")
      : isSpace
        ? t("detail.nextStep.openSpaceBody")
        : t("detail.nextStep.readyBody");
    cta = launchTarget ? (
      <a
        href={launchTarget.href}
        target="_blank"
        rel="noreferrer"
        className="text-brand-strong hover:text-brand inline-flex items-center gap-1.5 text-[12px] font-medium"
      >
        {isTest
          ? t("detail.testService")
          : isSpace
            ? t("detail.openSpace", { integration: launchIntegrationLabel ?? "Eneo" })
            : t("detail.openDestination")}
        <ArrowUpRight className="size-3.5" aria-hidden />
      </a>
    ) : null;
  }

  return (
    <Card className="border-brand/20 bg-brand-muted/35 grid content-start gap-2.5 px-5 py-4">
      <span className="text-brand-strong font-mono text-[10.5px] tracking-[0.08em] uppercase">
        {t("detail.nextStep.eyebrow")}
      </span>
      <div className="grid gap-1">
        <h3 className="text-[15px] font-semibold tracking-[-0.01em]">{title}</h3>
        <p className="text-muted-foreground text-[12px] leading-relaxed">{body}</p>
      </div>
      {cta ? <div className="mt-1">{cta}</div> : null}
    </Card>
  );
}

function NextStepLink({ href, label }: { href: string; label: string }) {
  // Same-page hashes must stay bare anchors — the locale-aware Link would
  // prefix them into a route.
  const samePage = href.startsWith("#");
  return (
    <Button
      variant="outline"
      size="sm"
      nativeButton={false}
      render={samePage ? <a href={href} /> : <Link href={href} />}
    >
      {label}
    </Button>
  );
}

/** The one number an operator reads from a finished eval run, per metric family. */
function evalHeadlineMetric(summary: EvalRunSummary, t: ServicesT, format: Formatter): string {
  const a = summary.a;
  switch (a.metricKind) {
    case "retrieval": {
      const p1 = a.meanPrecisionAtK[0];
      return p1 !== undefined
        ? t("detail.quality.evalMetricRetrieval", {
            value: format.number(p1, { maximumFractionDigits: 2 }),
          })
        : t("detail.quality.evalMetricMrr", {
            value: format.number(a.meanMrr, { maximumFractionDigits: 2 }),
          });
    }
    case "answer":
      return t("detail.quality.evalMetricAnswer", {
        value: format.number(a.meanAnswerScore ?? a.meanCitationPrecision, {
          maximumFractionDigits: 2,
        }),
      });
    case "toolflow":
      return t("detail.quality.evalMetricToolflow", { pct: Math.round(a.toolCallRate * 100) });
  }
}

/** The Kvalitet tiles: usage, groundedness, open gaps, source health. */
function QualityStrip({
  overview,
  stats,
  trackingEnabled,
  statsByCollection,
  openGapCount,
  serviceSlug,
  canReadInsights,
  canManageEvals,
  t,
  format,
}: {
  overview: ServiceOverview;
  stats: ServiceQueryStats | null;
  trackingEnabled: boolean;
  statsByCollection: Map<string, { lastCrawlStartedAt: Date | null }>;
  openGapCount: number;
  serviceSlug: string;
  canReadInsights: boolean;
  canManageEvals: boolean;
  t: ServicesT;
  format: Formatter;
}) {
  const { detail, sourceAttention } = overview;
  const attentionTotal = sourceAttention.reduce((sum, entry) => sum + entry.count, 0);
  const firstCollection = detail.collections[0] ?? null;
  const firstSync = firstCollection
    ? (statsByCollection.get(firstCollection.collectionId)?.lastCrawlStartedAt ?? null)
    : null;

  const total = stats?.total7d ?? 0;
  const prior = stats?.prior7d ?? 0;
  const zeroHitPct = total > 0 ? Math.round(((stats?.zeroHit7d ?? 0) / total) * 100) : 0;
  const deltaPct = prior > 0 ? Math.round(((total - prior) / prior) * 100) : null;

  return (
    <StatStrip cols={4}>
      <StatTile
        icon={TrendingUp}
        label={t("detail.quality.queriesLabel")}
        value={trackingEnabled ? format.number(total) : t("detail.quality.trackingOffValue")}
      >
        {trackingEnabled ? (
          total === 0 ? (
            <span className="text-muted-foreground text-[12px]">
              {t("detail.quality.noQueriesYet")}
            </span>
          ) : deltaPct !== null ? (
            <span className="text-muted-foreground text-[12px]">
              <span className="text-foreground font-medium">
                {deltaPct >= 0 ? "+" : ""}
                {deltaPct} %
              </span>{" "}
              {t("detail.quality.vsPriorWeek")}
            </span>
          ) : (
            <span className="text-muted-foreground text-[12px]">
              {t("detail.quality.firstWeek")}
            </span>
          )
        ) : (
          <Link
            href="/settings"
            className="text-brand text-[12px] font-medium underline-offset-4 hover:underline"
          >
            {t("detail.quality.enableTracking")}
          </Link>
        )}
      </StatTile>
      <StatTile
        icon={ShieldCheck}
        label={t("detail.quality.groundedLabel")}
        value={
          trackingEnabled && total > 0
            ? `${100 - zeroHitPct} %`
            : trackingEnabled
              ? t("detail.quality.noQueriesValue")
              : t("detail.quality.trackingOffValue")
        }
      >
        {trackingEnabled && total > 0 ? (
          <span className="text-muted-foreground text-[12px]">
            {canManageEvals ? (
              <>
                {t("detail.quality.zeroHitShareNoLink", { pct: zeroHitPct })} ·{" "}
                <Link
                  href={`/evaluations?service=${serviceSlug}`}
                  className="text-brand font-medium underline-offset-4 hover:underline"
                >
                  {t("detail.quality.seeEvaluations")}
                </Link>
              </>
            ) : (
              t("detail.quality.zeroHitShareNoLink", { pct: zeroHitPct })
            )}
          </span>
        ) : trackingEnabled ? (
          <span className="text-muted-foreground text-[12px]">
            {t("detail.quality.noQueriesYet")}
          </span>
        ) : (
          <Link
            href="/settings"
            className="text-brand text-[12px] font-medium underline-offset-4 hover:underline"
          >
            {t("detail.quality.enableTracking")}
          </Link>
        )}
      </StatTile>
      <StatTile
        icon={Lightbulb}
        label={t("detail.quality.gapsLabel")}
        value={format.number(openGapCount)}
      >
        {openGapCount > 0 && canReadInsights ? (
          <Link
            href={`/insights?service=${serviceSlug}`}
            className="text-brand text-[12px] font-medium underline-offset-4 hover:underline"
          >
            {t("detail.quality.gapsReview")}
          </Link>
        ) : (
          <span className="text-muted-foreground text-[12px]">
            {openGapCount > 0
              ? t("detail.quality.gapsNeedInsightsRole")
              : t("detail.quality.gapsNone")}
          </span>
        )}
      </StatTile>
      <StatTile
        icon={HeartPulse}
        label={t("detail.quality.healthLabel")}
        value={
          attentionTotal === 0
            ? t("detail.quality.healthOk")
            : t("detail.quality.healthIssues", { count: attentionTotal })
        }
      >
        {firstCollection ? (
          <span className="text-muted-foreground text-[12px]">
            {firstCollection.name}
            {firstSync
              ? ` · ${t("detail.checklist.synced", { time: format.relativeTime(firstSync) })}`
              : null}
          </span>
        ) : (
          <span className="text-muted-foreground text-[12px]">
            {t("detail.quality.noKnowledge")}
          </span>
        )}
      </StatTile>
    </StatStrip>
  );
}

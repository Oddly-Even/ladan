import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getFormatter, getTranslations } from "next-intl/server";
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, embeddingModel } from "@/lib/db/schema";
import { listMcpServersForCollection } from "@/lib/mcp/mcp-servers";
import { resolveCollectionDeliveryState } from "@/lib/chain/delivery-status";
import { listCollections } from "@/lib/providers/collections";
import { listResourceTagsById } from "@/lib/resource-tags";
import { loadCreators } from "@/lib/audit/creators";
import { getSession } from "@/lib/auth/session";
import { CreatedByMeta } from "@/components/ui/created-by";
import { listSourceCatalog } from "@/lib/sources/source-catalog";
import { hasBrowsableContent } from "@/lib/sources/page-browse";
import { collectionEmbeddingClearance } from "@/lib/confidentiality/checks";
import { listDisabledSourceTypes } from "@/lib/instance-settings/source-types";
import { collectionDerivedClassification } from "@/lib/sources/classification-rollup";
import { ClearanceWarning } from "@/components/confidentiality/clearance-warning";
import { DerivedClassificationSummary } from "@/components/sources/derived-classification-summary";
import { collectionUsageSummary } from "@/lib/usage/summary";
import { listGapClusters } from "@/lib/analytics/gap-clusters";
import { listEvalSetsForCollection } from "@/lib/eval/store";
import { loadTopicTree } from "@/lib/topics/queries";
import { findBindingsForGrants } from "@/lib/grants/target-bindings";
import { mapServicesByCollectionIds, mapServicesByGrantIds } from "@/lib/services/relations";
import { loadConfig } from "@/lib/config";
import { KpiGrid, KpiCell, KPI_VALUE_CLASS } from "@/app/[locale]/(app)/_components/kpi-grid";
import { Badge } from "@/components/ui/badge";
import { StatusBadge } from "@/components/ui/status-badge";
import { PageHeader } from "@/components/ui/page-header";
import { Link } from "@/i18n/navigation";
import { Button } from "@/components/ui/button";
import { FileText, FolderTree, Globe, Plug, RefreshCw } from "lucide-react";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CollectionActions } from "./collection-actions";
import { CollectionChainStrip } from "./_components/collection-chain-strip";
import { CollectionTitleEditor } from "./_components/collection-title-editor";
import { AudienceMetadataCard } from "./_components/audience-metadata-card";
import { McpExposurePanel } from "./_components/mcp-exposure-panel";
import { CollectionQualityPanel } from "./_components/collection-quality-panel";
import { CollectionTopicsPanel } from "./_components/collection-topics-panel";
import { SourceCatalogPanel } from "./source-catalog-panel";
import { UsageSummarySection } from "@/app/[locale]/(app)/_components/usage-summary-section";
import { ResourceTagBadges } from "@/app/[locale]/(app)/_components/resource-tag-badges";
import { ResourceTagEditor } from "@/app/[locale]/(app)/_components/resource-tag-editor";
import { ServiceChips } from "@/app/[locale]/(app)/_components/service-refs";

export const dynamic = "force-dynamic";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("Collections.detail");
  return { title: t("metaTitle") };
}

/** Tabs a `?tab=` deep-link may open (cross-links from grant pages use `crawls`). */
const COLLECTION_TABS = ["overview", "crawls", "topics", "endpoints", "quality"] as const;

export default async function CollectionPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ tab?: string }>;
}) {
  const { slug } = await params;
  const { tab } = await searchParams;
  const initialTab = COLLECTION_TABS.find((v) => v === tab) ?? "overview";
  const [t, format] = await Promise.all([getTranslations("Collections.detail"), getFormatter()]);

  const [row] = await db
    .select({ collection, model: embeddingModel })
    .from(collection)
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .where(eq(collection.slug, slug))
    .limit(1);
  if (!row) notFound();
  const { collection: c, model } = row;

  const [
    catalog,
    mcpServers,
    usage,
    tags,
    delivery,
    allCollections,
    browsable,
    clearance,
    derived,
    openGaps,
    evalSets,
    topicTree,
    disabledSourceTypes,
  ] = await Promise.all([
    listSourceCatalog(c.slug, model.id),
    listMcpServersForCollection(c.slug),
    collectionUsageSummary(c.id),
    listResourceTagsById("collection", c.id),
    resolveCollectionDeliveryState(c.id),
    listCollections(),
    hasBrowsableContent(c.id),
    collectionEmbeddingClearance(c.id),
    collectionDerivedClassification(c.id),
    listGapClusters({ status: "open", collectionId: c.id }),
    listEvalSetsForCollection(c.id),
    loadTopicTree(c.id),
    listDisabledSourceTypes(),
  ]);

  // Destination per delivery reaching this space: the integration binding
  // (Eneo space name / OpenWebUI model), the completion-endpoint chat surface,
  // or headless. `delivery.grants` includes unrestricted grants (empty ceiling
  // reaches every space) so the tab list can never contradict the header chip.
  const [scopedBindings, serviceByGrant, servicesByCollection] = await Promise.all([
    findBindingsForGrants(delivery.grants.map((g) => g.apiKeyId)),
    mapServicesByGrantIds(delivery.grants.map((g) => g.apiKeyId)),
    mapServicesByCollectionIds([c.id]),
  ]);
  // Every service declaring this space as knowledge — the "used by" loop back
  // to Tjänster, and the reason deletion is blocked while attached.
  const consumingServices = servicesByCollection.get(c.id) ?? [];
  const bindingByGrant = new Map(scopedBindings.map((b) => [b.apiKeyId, b]));
  const deliveryRows = delivery.grants.map((g) => {
    const binding = bindingByGrant.get(g.apiKeyId);
    const destination = binding
      ? {
          type: binding.targetType as string,
          label:
            binding.targetType === "eneo"
              ? (binding.targetMeta?.spaceName ?? binding.targetRef)
              : binding.targetRef,
        }
      : g.deliveries.some((entry) => entry.kind === "chat")
        ? { type: "chat", label: null }
        : null;
    const owner = serviceByGrant.get(g.apiKeyId);
    return {
      id: g.apiKeyId,
      name: g.name,
      destination,
      unrestricted: g.unrestricted,
      service: owner
        ? { id: owner.id, slug: owner.slug, name: owner.name, archived: owner.archived }
        : null,
    };
  });

  // The resource's current user content tags — the editor's starting set.
  const contentTags = tags
    .filter((t) => t.kind === "user" && t.scope === "content")
    .map((t) => ({ key: t.key, label: t.label }));

  // Wizard inputs for "Skapa API-nyckel" from the Endpoints tab — mirrors the
  // /api-keys page: the collection picker offers every collection (this one
  // pre-checked).
  const wizardCollections = allCollections.map((col) => ({
    id: col.id,
    slug: col.slug,
    name: col.name,
  }));

  // Overview "last indexed" spans the whole space — every source kind
  // (web/push/dataset documents via data_source.collection_id) plus manual
  // uploads (uploaded_file.processed_at). GREATEST ignores NULLs, so a space
  // with only one kind of content still resolves correctly.
  const [lastIndexedRow] = await db.execute<{ last_indexed: Date | null }>(sql`
    SELECT GREATEST(
      (SELECT MAX(sd.fetched_at)
         FROM source_document sd
         JOIN data_source ds ON ds.id = sd.data_source_id
         WHERE ds.collection_id = ${c.id}::uuid),
      (SELECT MAX(uf.processed_at)
         FROM uploaded_file uf
         WHERE uf.collection_id = ${c.id}::uuid)
    ) AS last_indexed
  `);
  const mostRecentFetched = lastIndexedRow?.last_indexed
    ? new Date(lastIndexedRow.last_indexed)
    : null;

  const maxUploadMb = Math.round(loadConfig().MAX_UPLOAD_BYTES / (1024 * 1024));

  const session = await getSession();
  const createdBy = (await loadCreators("collection", [c.id])).get(c.id) ?? null;

  // Chain-strip inputs — reuse the loaded catalog: statusSummary counts feed
  // the källor cell, the paired knowledge endpoint's params give the space's
  // capability count (search is always one bundle).
  const statusCount = (statuses: string[]) =>
    catalog.statusSummary
      .filter((s) => statuses.includes(s.status))
      .reduce((sum, s) => sum + s.count, 0);
  const sourcesRunning = statusCount(["running", "queued"]);
  const sourcesAttention = statusCount(["failed", "overdue"]);
  const soleTitle = catalog.entries.length === 1 ? (catalog.entries[0]?.title ?? null) : null;
  const knowledgeParams = mcpServers.find((s) => s.templateId === "knowledge")?.parameterValues;
  const capabilityCount =
    1 +
    (knowledgeParams?.enable_tabular === true ? 1 : 0) +
    (knowledgeParams?.enable_file_upload === true ? 1 : 0);
  const deliveryChipTone =
    delivery.state === "active"
      ? "positive"
      : delivery.state === "outOfSync"
        ? "negative"
        : "warning";
  const tStates = await getTranslations("DeliveryState");

  return (
    <div>
      <PageHeader
        backHref="/collections"
        backLabel={t("backLabel")}
        title={
          <span className="flex flex-wrap items-center gap-3">
            <CollectionTitleEditor slug={c.slug} name={c.name} />
            <StatusBadge tone={deliveryChipTone}>{tStates(delivery.state)}</StatusBadge>
          </span>
        }
        subtitle={
          <span className="grid gap-2">
            <span className="flex flex-wrap items-center gap-x-2 gap-y-1 font-mono text-[12px]">
              <span>{c.slug}</span>
              <span aria-hidden>·</span>
              <span title={t("modelTooltip", { dim: model.dim })}>{model.name}</span>
              <span aria-hidden>·</span>
              <span>{t("dim", { dim: model.dim })}</span>
              <span aria-hidden>·</span>
              <span>{t("meta.sources", { count: catalog.totals.sources })}</span>
              {sourcesRunning > 0 ? (
                <>
                  <span aria-hidden>·</span>
                  <span>{t("meta.indexing")}</span>
                </>
              ) : null}
            </span>
            <span className="flex flex-wrap items-center gap-2">
              <ResourceTagBadges tags={tags} />
              {c.externallyManaged ? null : (
                <ResourceTagEditor
                  target={{ kind: "collection", slug: c.slug }}
                  aiSuggest={{ type: "collection", resourceId: c.id }}
                  initialTags={contentTags}
                />
              )}
            </span>
            {consumingServices.length > 0 ? (
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="text-muted-foreground text-[12px]">{t("usedByServices")}</span>
                <ServiceChips services={consumingServices} anchor="knowledge" max={4} />
              </span>
            ) : null}
            <DerivedClassificationSummary
              authority={derived.authority}
              sensitivity={derived.sensitivity}
              label={t("derivedClassificationLabel")}
              title={t("derivedClassificationHint")}
            />
            <CreatedByMeta
              createdAtIso={new Date(c.createdAt).toISOString()}
              createdBy={createdBy}
              createdByIsSelf={
                !!createdBy && createdBy.kind === "operator" && createdBy.ref === session?.userId
              }
            />
          </span>
        }
        action={
          browsable ? (
            <Button
              variant="outline"
              nativeButton={false}
              render={<Link href={`/collections/${c.slug}/browse`} />}
            >
              <FolderTree data-icon="inline-start" strokeWidth={1.5} aria-hidden />
              {t("browseButton")}
            </Button>
          ) : null
        }
      />

      {clearance && !clearance.ok ? (
        <ClearanceWarning
          className="mt-6"
          verdict={clearance}
          modelName={clearance.modelName}
          scope={t("clearanceScope")}
        />
      ) : null}

      <div className="mt-6">
        <CollectionChainStrip
          sources={{
            count: catalog.totals.sources,
            running: sourcesRunning,
            attention: sourcesAttention,
            soleTitle,
          }}
          capabilityCount={capabilityCount}
          delivery={{
            state: delivery.state,
            grantCount: delivery.grants.length,
            activeCount: delivery.grants.filter((g) => g.state === "active").length,
          }}
          collectionId={c.id}
          collectionSlug={c.slug}
          wizardCollections={wizardCollections}
        />
      </div>

      {/* key: `defaultValue` is only read at mount, so a same-page `?tab=` link
          (e.g. the chain strip's delivery cell) must remount the tabs. */}
      <Tabs key={initialTab} defaultValue={initialTab} className="mt-8">
        <TabsList variant="line">
          <TabsTrigger value="overview">{t("tabs.overview")}</TabsTrigger>
          <TabsTrigger value="crawls">
            {t("tabs.crawls")}
            <Badge variant="soft" className="ml-2">
              {t("tabs.filesBadge")}
            </Badge>
          </TabsTrigger>
          <TabsTrigger value="topics">{t("tabs.topics")}</TabsTrigger>
          <TabsTrigger value="endpoints">
            {t("tabs.mcp")}
            {delivery.state !== "active" ? (
              <>
                <span aria-hidden className="bg-warning ml-1.5 size-1.5 shrink-0 rounded-full" />
                <span className="sr-only">{t("tabs.mcpNeedsDelivery")}</span>
              </>
            ) : null}
          </TabsTrigger>
          <TabsTrigger value="quality">{t("tabs.quality")}</TabsTrigger>
        </TabsList>

        <TabsContent value="overview">
          <section className="mb-8">
            <KpiGrid>
              <KpiCell
                icon={<Globe className="size-3.5" strokeWidth={1.5} aria-hidden />}
                label={t("overview.sources")}
                value={
                  <span className={KPI_VALUE_CLASS}>{format.number(catalog.totals.sources)}</span>
                }
                sub={t("overview.sourcesHint")}
              />
              <KpiCell
                icon={<FileText className="size-3.5" strokeWidth={1.5} aria-hidden />}
                label={t("overview.files")}
                value={<span className={KPI_VALUE_CLASS}>{format.number(catalog.fileTotal)}</span>}
                sub={t("overview.filesHint")}
              />
              <KpiCell
                icon={<RefreshCw className="size-3.5" strokeWidth={1.5} aria-hidden />}
                label={t("overview.lastCrawl")}
                value={
                  <span className="font-heading text-[22px] leading-tight font-bold tracking-[-0.02em]">
                    {mostRecentFetched
                      ? format.dateTime(mostRecentFetched, {
                          day: "numeric",
                          month: "short",
                          hour: "2-digit",
                          minute: "2-digit",
                        })
                      : t("overview.never")}
                  </span>
                }
                sub={t("overview.lastCrawlHint")}
              />
              <KpiCell
                icon={<Plug className="size-3.5" strokeWidth={1.5} aria-hidden />}
                label={t("overview.mcp")}
                value={<span className={KPI_VALUE_CLASS}>{format.number(mcpServers.length)}</span>}
                sub={t("overview.mcpHint")}
                href={`/mcp-servers?collection=${c.slug}`}
              />
            </KpiGrid>
          </section>

          <section className="mb-8">
            <AudienceMetadataCard
              slug={c.slug}
              audienceDescription={c.audienceDescription}
              exampleQuestions={c.exampleQuestions}
            />
          </section>

          <UsageSummarySection summary={usage} />

          <section className="mt-8">
            <CollectionActions slug={c.slug} services={consumingServices} />
          </section>
        </TabsContent>

        <TabsContent value="crawls">
          <SourceCatalogPanel
            collectionSlug={c.slug}
            catalog={catalog}
            maxUploadMb={maxUploadMb}
            embeddingModelName={model.name}
            disabledSourceTypes={disabledSourceTypes}
          />
        </TabsContent>

        <TabsContent value="endpoints">
          <McpExposurePanel
            servers={mcpServers}
            scopedKeys={deliveryRows}
            collectionId={c.id}
            wizardCollections={wizardCollections}
          />
        </TabsContent>

        <TabsContent value="topics">
          <CollectionTopicsPanel topics={topicTree.topics} minedAt={topicTree.minedAt} />
        </TabsContent>

        <TabsContent value="quality">
          <CollectionQualityPanel gaps={openGaps} evalSets={evalSets} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

/**
 * Source commands — shared controller for `src/app/actions/sources.ts` and the
 * management MCP tools. Covers crawl sources, push sources, links, and crawl
 * runs. Commands take already-validated input. UI-form affordances (preview,
 * sitemap coverage, municipality autocomplete, single-page content) stay as
 * plain actions — they are not management operations and are not over MCP.
 */
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, collectionSource, dataSource } from "@/lib/db/schema";
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { addResourceTags } from "@/lib/resource-tags";
import { listDocumentsWithPii } from "@/lib/pii/list";
import { PII_KINDS } from "@/lib/pii/kinds";
import type {
  CrawlPageDelete,
  CrawlSourceCreate,
  CrawlSourceUpdate,
  LinkExistingSource,
  SubScopeCreate,
} from "@/lib/schemas/crawl-source";
import type {
  CaptureDocument,
  DatasetCadenceUpdate,
  DatasetSourceCreate,
  PushSourceCreate,
} from "@/lib/schemas/data-source";
import {
  createCrawlSourceForCollection,
  createOrphanCrawlSource,
  createSubScopeForCollection,
  deleteCrawledPage,
  deleteCrawlSource,
  linkExistingCrawlSourceToCollection,
  listAllCrawlSources,
  listCrawlSourcesForCollection,
  loadCrawlSourceInCollection,
  pauseSource,
  resumeSource,
  syncRobotsForSource,
  unlinkSourceFromCollection,
  updateCrawlSource,
} from "@/lib/sources/crawl-sources";
import {
  createDatasetSourceForCollection,
  createPushDataSourceForCollection,
  deleteDatasetSource,
  deletePushDataSource,
  listAllDataSources,
  loadDataSource,
  setDataSourcePaused,
  updateDatasetSourceCadence,
  type DataSourceOverviewItem,
} from "@/lib/data-sources/data-sources";
import { enqueueDatasetPull } from "@/lib/queue/file-ingest-queue";
import {
  buildDatasetProviderConfig,
  datasetParamsSummary,
} from "@/lib/source-catalog/providers/config";
import {
  captureDocumentToCollection,
  listPushDocuments,
  pushSourceProgress,
  retryFailedPushDocuments,
  type ListPushDocumentsOptions,
} from "@/lib/data-sources/documents";
import {
  cancelRun,
  enqueueRun,
  listRunPagesForRun,
  listRunsForSource,
  liveRunsAggregate,
  runCostsForRuns,
  runPageCountsForRuns,
} from "@/lib/sources/crawl-runs";
import { actorFields } from "./audit";
import { PageShape } from "./pagination";

// ---------------------------------------------------------------------------
// Operator-domain write guards (single-tenant department blast-radius).
//
// A source has no scope of its own — its domain is the domain of the
// collection(s) it belongs to. These resolve the owning collection id(s) for a
// mutation and run `authz.requireOn("update", "Source", ids)`, so a scoped
// operator can only mutate sources inside their own domains. Unscoped contexts
// (admins, MCP api-key, workers) pass straight through. A collection-less
// target (an orphan crawl source) is mutable by admins only — a scoped operator
// gets the empty-id sentinel, which is never writable.
// ---------------------------------------------------------------------------
const NO_DOMAIN_SENTINEL = "__no-domain__";

async function requireWritableCollectionSlug(authz: AuthzContext, slug: string): Promise<string> {
  const [row] = await db
    .select({ id: collection.id })
    .from(collection)
    .where(eq(collection.slug, slug))
    .limit(1);
  if (!row) throw new Error(`collection ${slug} not found`);
  authz.requireOn("update", "Source", [row.id]);
  return row.id;
}

/** Every collection a mutation of `crawlSourceId` would touch must be writable. */
async function requireWritableCrawlSource(
  authz: AuthzContext,
  crawlSourceId: string,
): Promise<void> {
  if (authz.scope.unscoped) {
    authz.require("update", "Source");
    return;
  }
  const rows = await db
    .select({ id: collectionSource.collectionId })
    .from(collectionSource)
    .where(eq(collectionSource.crawlSourceId, crawlSourceId));
  const ids = rows.map((r) => r.id);
  authz.requireOn("update", "Source", ids.length > 0 ? ids : [NO_DOMAIN_SENTINEL]);
}

async function requireWritableDataSource(authz: AuthzContext, dataSourceId: string): Promise<void> {
  if (authz.scope.unscoped) {
    authz.require("update", "Source");
    return;
  }
  const [row] = await db
    .select({ id: dataSource.collectionId })
    .from(dataSource)
    .where(eq(dataSource.id, dataSourceId))
    .limit(1);
  authz.requireOn("update", "Source", row ? [row.id] : [NO_DOMAIN_SENTINEL]);
}

export function listSourcesCommand(authz: AuthzContext, collectionSlug: string) {
  authz.require("read", "Source");
  return listCrawlSourcesForCollection(collectionSlug);
}

export function listLinkableSourcesCommand(authz: AuthzContext, collectionSlug: string) {
  authz.require("read", "Source");
  return listAllCrawlSources(authz.scope).then((all) =>
    all.filter((s) => !s.collections.some((c) => c.slug === collectionSlug)),
  );
}

export async function createSourceCommand(
  authz: AuthzContext,
  collectionSlug: string,
  input: CrawlSourceCreate,
) {
  await requireWritableCollectionSlug(authz, collectionSlug);
  return withAudit(
    {
      action: "admin.crawl_source.create",
      ...actorFields(authz),
      targetType: "crawl_source",
      params: { collectionSlug, ...input },
    },
    async () => {
      const { source } = await createCrawlSourceForCollection(collectionSlug, input);
      return source;
    },
  );
}

export async function createSubScopeCommand(
  authz: AuthzContext,
  targetCollectionSlug: string,
  input: SubScopeCreate,
) {
  await requireWritableCollectionSlug(authz, targetCollectionSlug);
  return withAudit(
    {
      action: "admin.crawl_source.create",
      ...actorFields(authz),
      targetType: "crawl_source",
      targetId: input.parentCrawlSourceId,
      params: { subtype: "sub-scope", targetCollectionSlug, ...input },
    },
    () => createSubScopeForCollection(targetCollectionSlug, input),
  );
}

export async function linkExistingSourceCommand(
  authz: AuthzContext,
  collectionSlug: string,
  input: LinkExistingSource,
) {
  await requireWritableCollectionSlug(authz, collectionSlug);
  return withAudit(
    {
      action: "admin.crawl_source.update",
      ...actorFields(authz),
      targetType: "crawl_source",
      targetId: input.crawlSourceId,
      params: { subtype: "link-existing", collectionSlug, ...input },
    },
    () => linkExistingCrawlSourceToCollection(collectionSlug, input.crawlSourceId),
  );
}

export async function linkSourceToCollectionsCommand(
  authz: AuthzContext,
  sourceId: string,
  collectionSlugs: string[],
) {
  const slugs = [...new Set(collectionSlugs.filter((s) => typeof s === "string" && s.length > 0))];
  if (slugs.length === 0) throw new Error("No collections selected");
  // Every target collection must be writable — stops a scoped operator linking
  // a source into a foreign domain.
  for (const slug of slugs) await requireWritableCollectionSlug(authz, slug);
  return withAudit(
    {
      action: "admin.crawl_source.update",
      ...actorFields(authz),
      targetType: "crawl_source",
      targetId: sourceId,
      params: { subtype: "link-existing", collectionSlugs: slugs },
    },
    async () => {
      let linked = 0;
      for (const slug of slugs) {
        const result = await linkExistingCrawlSourceToCollection(slug, sourceId);
        if (!result.alreadyLinked) linked += 1;
      }
      return { linked, slugs };
    },
  );
}

export async function createPushSourceCommand(
  authz: AuthzContext,
  collectionSlug: string,
  input: PushSourceCreate,
) {
  await requireWritableCollectionSlug(authz, collectionSlug);
  return withAudit(
    {
      action: "admin.data_source.create",
      ...actorFields(authz),
      targetType: "data_source",
      params: { collectionSlug, ...input },
    },
    () => createPushDataSourceForCollection(collectionSlug, input),
  );
}

export async function createDatasetSourceCommand(
  authz: AuthzContext,
  collectionSlug: string,
  input: DatasetSourceCreate,
) {
  await requireWritableCollectionSlug(authz, collectionSlug);
  // The flat create shape carries every provider's fields; pick exactly the
  // configured provider's and re-validate, so stray cross-provider fields
  // never reach the stored config blob.
  const config = buildDatasetProviderConfig(input.provider, input);
  return withAudit(
    {
      action: "admin.data_source.create",
      ...actorFields(authz),
      targetType: "data_source",
      params: {
        collectionSlug,
        name: input.name,
        provider: input.provider,
        ...datasetParamsSummary(input),
      },
    },
    async () => {
      const source = await createDatasetSourceForCollection(collectionSlug, {
        name: input.name,
        config,
      });
      // First pull right away — the sweep would also catch it within a minute.
      await enqueueDatasetPull(source.id);
      return source;
    },
  );
}

/** Manual "pull now" for one dataset source. Coalesces with an in-flight sweep tick. */
export async function triggerDatasetPullCommand(authz: AuthzContext, id: string) {
  await requireWritableDataSource(authz, id);
  return withAudit(
    {
      action: "admin.data_source.trigger_pull",
      ...actorFields(authz),
      targetType: "data_source",
      targetId: id,
      params: { id },
    },
    async () => {
      const source = await loadDataSource(id, authz.scope);
      if (!source || source.kind !== "dataset") {
        throw new Error("Dataset source not found");
      }
      await enqueueDatasetPull(id);
      return { enqueued: true };
    },
  );
}

/** Change a dataset source's pull cadence; the next pull reschedules from now. */
export async function setDatasetSourceCadenceCommand(
  authz: AuthzContext,
  id: string,
  input: DatasetCadenceUpdate,
) {
  await requireWritableDataSource(authz, id);
  return withAudit(
    {
      action: "admin.data_source.update",
      ...actorFields(authz),
      targetType: "data_source",
      targetId: id,
      params: { id, ...input },
    },
    async () => {
      const updated = await updateDatasetSourceCadence(id, input.refreshIntervalMinutes);
      if (!updated) throw new Error("Dataset source not found");
      return updated;
    },
  );
}

export async function setDatasetSourcePausedCommand(
  authz: AuthzContext,
  id: string,
  paused: boolean,
) {
  await requireWritableDataSource(authz, id);
  return withAudit(
    {
      action: paused ? "admin.data_source.pause" : "admin.data_source.resume",
      ...actorFields(authz),
      targetType: "data_source",
      targetId: id,
      params: { id, paused },
    },
    () => setDataSourcePaused(id, paused),
  );
}

export async function deleteDatasetSourceCommand(authz: AuthzContext, id: string) {
  await requireWritableDataSource(authz, id);
  return withAudit(
    {
      action: "admin.data_source.delete",
      ...actorFields(authz),
      targetType: "data_source",
      targetId: id,
      params: { id, kind: "dataset" },
    },
    () => deleteDatasetSource(id),
  );
}

/** All dataset sources across collections. */
export function listDatasetSourcesCommand(authz: AuthzContext): Promise<DataSourceOverviewItem[]> {
  authz.require("read", "Source");
  return listAllDataSources(authz.scope).then((all) => all.filter((s) => s.kind === "dataset"));
}

/** All push sources across collections, for the `/sources/push` overview. */
export function listPushSourcesCommand(authz: AuthzContext): Promise<DataSourceOverviewItem[]> {
  authz.require("read", "Source");
  return listAllDataSources(authz.scope).then((all) => all.filter((s) => s.kind === "push"));
}

export async function loadPushSourceCommand(authz: AuthzContext, id: string) {
  authz.require("read", "Source");
  const source = await loadDataSource(id, authz.scope);
  if (!source || source.kind !== "push") return null;
  const progress = await pushSourceProgress(id);
  return { source, counts: progress.counts };
}

/** Counts only — the cheap poll target for the detail page's live status board. */
export async function pushSourceProgressCommand(authz: AuthzContext, id: string) {
  authz.require("read", "Source");
  const progress = await pushSourceProgress(id);
  return progress.counts;
}

export function listPushDocumentsCommand(
  authz: AuthzContext,
  id: string,
  opts: ListPushDocumentsOptions,
) {
  authz.require("read", "Source");
  return listPushDocuments(id, opts);
}

export const ListDocumentsWithPiiShape = {
  collectionId: z.uuid().optional().describe("Restrict to one collection."),
  kind: z
    .enum(PII_KINDS)
    .optional()
    .describe("Restrict to documents containing one kind (default: any kind)."),
  ...PageShape,
};
export const ListDocumentsWithPiiSchema = z.object(ListDocumentsWithPiiShape);
export type ListDocumentsWithPiiInput = z.infer<typeof ListDocumentsWithPiiSchema>;

/**
 * Documents flagged by the ingest PII scan (kinds + counts only, never the
 * matched values or the text). Read-only — backs the DPO inventory view.
 */
export function listDocumentsWithPiiCommand(
  authz: AuthzContext,
  input: ListDocumentsWithPiiInput = {},
) {
  authz.require("read", "Source");
  return listDocumentsWithPii(input);
}

export async function setPushSourcePausedCommand(authz: AuthzContext, id: string, paused: boolean) {
  await requireWritableDataSource(authz, id);
  return withAudit(
    {
      action: paused ? "admin.data_source.pause" : "admin.data_source.resume",
      ...actorFields(authz),
      targetType: "data_source",
      targetId: id,
      params: { id, paused },
    },
    () => setDataSourcePaused(id, paused),
  );
}

export async function retryFailedPushDocumentsCommand(authz: AuthzContext, id: string) {
  await requireWritableDataSource(authz, id);
  return withAudit(
    {
      action: "admin.data_source.retry_failed",
      ...actorFields(authz),
      targetType: "data_source",
      targetId: id,
      params: { id },
    },
    () => retryFailedPushDocuments(id),
  );
}

export async function deletePushSourceCommand(authz: AuthzContext, id: string) {
  await requireWritableDataSource(authz, id);
  return withAudit(
    {
      action: "admin.data_source.delete",
      ...actorFields(authz),
      targetType: "data_source",
      targetId: id,
      params: { id },
    },
    () => deletePushDataSource(id),
  );
}

export async function captureDocumentCommand(
  authz: AuthzContext,
  collectionSlug: string,
  input: CaptureDocument,
) {
  await requireWritableCollectionSlug(authz, collectionSlug);
  return withAudit(
    {
      action: "data_source.document.upsert",
      ...actorFields(authz),
      targetType: "source_document",
      resolveTargetId: (doc) => doc.id,
      // Title only — the document body is user content, not an audit param.
      params: { collectionSlug, title: input.title },
    },
    () => captureDocumentToCollection(collectionSlug, input),
  );
}

export function createOrphanSourceCommand(authz: AuthzContext, input: CrawlSourceCreate) {
  // An orphan source belongs to no collection, so it has no domain — only an
  // unscoped operator (admin) may create one. A scoped operator is denied.
  authz.requireOn("update", "Source", authz.scope.unscoped ? [] : [NO_DOMAIN_SENTINEL]);
  return withAudit(
    {
      action: "admin.crawl_source.create",
      ...actorFields(authz),
      targetType: "crawl_source",
      params: { subtype: "orphan", ...input },
    },
    async () => {
      const { source } = await createOrphanCrawlSource(input);
      return source;
    },
  );
}

export async function deleteSourceStandaloneCommand(authz: AuthzContext, sourceId: string) {
  await requireWritableCrawlSource(authz, sourceId);
  return withAudit(
    {
      action: "admin.crawl_source.delete",
      ...actorFields(authz),
      targetType: "crawl_source",
      targetId: sourceId,
      params: { sourceId },
    },
    () => deleteCrawlSource(sourceId),
  );
}

/**
 * Delete one indexed page from a crawl source (right-to-erasure path). The
 * page's URL is excluded from future crawls unless the caller opts out.
 */
export async function deleteCrawledPageCommand(authz: AuthzContext, input: CrawlPageDelete) {
  await requireWritableCrawlSource(authz, input.sourceId);
  return withAudit(
    {
      action: "admin.crawl_page.delete",
      ...actorFields(authz),
      targetType: "source_document",
      params: input,
    },
    async () => {
      const result = await deleteCrawledPage(input.sourceId, input.url, {
        excludeFromFutureCrawls: input.excludeFromFutureCrawls,
      });
      if (result.kind === "not-found") throw new Error("Page not found");
      return result;
    },
  );
}

export async function unlinkSourceCommand(
  authz: AuthzContext,
  collectionSlug: string,
  sourceId: string,
) {
  await requireWritableCollectionSlug(authz, collectionSlug);
  return withAudit(
    {
      action: "admin.crawl_source.update",
      ...actorFields(authz),
      targetType: "crawl_source",
      targetId: sourceId,
      params: { subtype: "unlink", collectionSlug, sourceId },
    },
    () => unlinkSourceFromCollection(collectionSlug, sourceId),
  );
}

export async function updateSourceCommand(
  authz: AuthzContext,
  collectionSlug: string,
  sourceId: string,
  input: CrawlSourceUpdate,
) {
  await requireWritableCollectionSlug(authz, collectionSlug);
  return withAudit(
    {
      action: "admin.crawl_source.update",
      ...actorFields(authz),
      targetType: "crawl_source",
      targetId: sourceId,
      params: { collectionSlug, ...input },
    },
    async () => {
      const updated = await updateCrawlSource(sourceId, input);
      if (!updated) throw new Error(`source ${sourceId} not found`);
      return updated;
    },
  );
}

export async function syncRobotsCommand(authz: AuthzContext, sourceId: string) {
  await requireWritableCrawlSource(authz, sourceId);
  return withAudit(
    {
      action: "admin.crawl_source.update",
      ...actorFields(authz),
      targetType: "crawl_source",
      targetId: sourceId,
      params: { subtype: "robots-sync", sourceId },
    },
    async () => {
      const snapshot = await syncRobotsForSource(sourceId);
      if (!snapshot) throw new Error(`source ${sourceId} not found`);
      return snapshot;
    },
  );
}

/** Not audited here: `enqueueRun` records `crawl.run.start` itself. */
export async function triggerRunCommand(
  authz: AuthzContext,
  collectionSlug: string,
  sourceId: string,
  opts: { force?: boolean } = {},
) {
  await requireWritableCollectionSlug(authz, collectionSlug);
  const source = await loadCrawlSourceInCollection(collectionSlug, sourceId);
  if (!source) throw new Error(`source ${sourceId} not in collection ${collectionSlug}`);
  if (source.paused) throw new Error("Source is paused");
  const run = await enqueueRun(source.id, { force: opts.force });
  if (!run) throw new Error("A run is already queued or in progress");
  return run;
}

export function listRunsCommand(authz: AuthzContext, sourceId: string) {
  authz.require("read", "Source");
  return listRunsForSource(sourceId);
}

export async function listRunsWithCountsCommand(authz: AuthzContext, sourceId: string) {
  authz.require("read", "Source");
  const runs = await listRunsForSource(sourceId);
  const ids = runs.map((r) => r.id);
  const [counts, costs] = await Promise.all([runPageCountsForRuns(ids), runCostsForRuns(ids)]);
  return runs.map((r) => ({
    ...r,
    counts: counts.get(r.id) ?? null,
    cost: costs.get(r.id) ?? null,
  }));
}

export function liveRunsAggregateCommand(authz: AuthzContext) {
  authz.require("read", "Source");
  return liveRunsAggregate();
}

export function listRunPagesCommand(authz: AuthzContext, runId: string) {
  authz.require("read", "Source");
  return listRunPagesForRun(runId);
}

export function cancelRunCommand(authz: AuthzContext, runId: string) {
  authz.require("update", "Source");
  return withAudit(
    {
      action: "admin.crawl_run.cancel",
      ...actorFields(authz),
      targetType: "crawl_run",
      targetId: runId,
      params: { runId },
    },
    async () => {
      const result = await cancelRun(runId);
      if (result === "not-found") throw new Error("Run not found");
      if (result === "not-cancellable") throw new Error("Run is not queued or running");
      return result;
    },
  );
}

export async function pauseSourceCommand(authz: AuthzContext, sourceId: string) {
  await requireWritableCrawlSource(authz, sourceId);
  return withAudit(
    {
      action: "admin.crawl_source.pause",
      ...actorFields(authz),
      targetType: "crawl_source",
      targetId: sourceId,
      params: { sourceId },
    },
    async () => {
      const result = await pauseSource(sourceId);
      if (!result) throw new Error("Source not found");
      return result;
    },
  );
}

/**
 * Add operator tags to a crawl source. Add-semantics (not replace) so a bulk
 * "tag these N sources" never clobbers tags a source already carries — the
 * unique `(resourceType, resourceId, key)` index makes a re-apply a no-op.
 * Audited under the existing `admin.crawl_source.update` vocabulary with a
 * `subtype` tag, mirroring `setApiKeyTagsCommand`.
 */
export async function setSourceTagsCommand(
  authz: AuthzContext,
  sourceId: string,
  tags: { key: string; label: string }[],
) {
  await requireWritableCrawlSource(authz, sourceId);
  return withAudit(
    {
      action: "admin.crawl_source.update",
      ...actorFields(authz),
      targetType: "crawl_source",
      targetId: sourceId,
      params: { subtype: "set-tags", sourceId, tags },
    },
    async () => {
      await addResourceTags(
        tags.map((tag) => ({
          resourceType: "crawl_source" as const,
          resourceId: sourceId,
          key: tag.key,
          label: tag.label,
        })),
      );
      return { tagged: tags.length };
    },
  );
}

export async function resumeSourceCommand(authz: AuthzContext, sourceId: string) {
  await requireWritableCrawlSource(authz, sourceId);
  return withAudit(
    {
      action: "admin.crawl_source.resume",
      ...actorFields(authz),
      targetType: "crawl_source",
      targetId: sourceId,
      params: { sourceId },
    },
    async () => {
      const result = await resumeSource(sourceId);
      if (!result) throw new Error("Source not found");
      return result;
    },
  );
}

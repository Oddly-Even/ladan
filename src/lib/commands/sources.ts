/**
 * Source commands — shared controller for `src/app/actions/sources.ts` and the
 * management MCP tools. Covers crawl sources, push sources, links, and crawl
 * runs. Commands take already-validated input. UI-form affordances (preview,
 * sitemap coverage, municipality autocomplete, single-page content) stay as
 * plain actions — they are not management operations and are not over MCP.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import type {
  CrawlSourceCreate,
  CrawlSourceUpdate,
  LinkExistingSource,
  SubScopeCreate,
} from "@/lib/schemas/crawl-source";
import type { CaptureDocument, PushSourceCreate } from "@/lib/schemas/data-source";
import {
  createCrawlSourceForCollection,
  createOrphanCrawlSource,
  createSubScopeForCollection,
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
  createPushDataSourceForCollection,
  deletePushDataSourceInCollection,
  renamePushDataSourceInCollection,
} from "@/lib/data-sources/data-sources";
import { captureDocumentToCollection } from "@/lib/data-sources/documents";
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

export function listSourcesCommand(authz: AuthzContext, collectionSlug: string) {
  authz.require("read", "Source");
  return listCrawlSourcesForCollection(collectionSlug);
}

export function listLinkableSourcesCommand(authz: AuthzContext, collectionSlug: string) {
  authz.require("read", "Source");
  return listAllCrawlSources().then((all) =>
    all.filter((s) => !s.collections.some((c) => c.slug === collectionSlug)),
  );
}

export function createSourceCommand(
  authz: AuthzContext,
  collectionSlug: string,
  input: CrawlSourceCreate,
) {
  authz.require("update", "Source");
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

export function createSubScopeCommand(
  authz: AuthzContext,
  targetCollectionSlug: string,
  input: SubScopeCreate,
) {
  authz.require("update", "Source");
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

export function linkExistingSourceCommand(
  authz: AuthzContext,
  collectionSlug: string,
  input: LinkExistingSource,
) {
  authz.require("update", "Source");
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

export function linkSourceToCollectionsCommand(
  authz: AuthzContext,
  sourceId: string,
  collectionSlugs: string[],
) {
  authz.require("update", "Source");
  const slugs = [...new Set(collectionSlugs.filter((s) => typeof s === "string" && s.length > 0))];
  if (slugs.length === 0) throw new Error("No collections selected");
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

export function createPushSourceCommand(
  authz: AuthzContext,
  collectionSlug: string,
  input: PushSourceCreate,
) {
  authz.require("update", "Source");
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

export function renamePushSourceCommand(
  authz: AuthzContext,
  collectionSlug: string,
  slug: string,
  name: string,
) {
  authz.require("update", "Source");
  return withAudit(
    {
      action: "admin.data_source.update",
      ...actorFields(authz),
      targetType: "data_source",
      params: { collectionSlug, slug, name },
    },
    () => renamePushDataSourceInCollection(collectionSlug, slug, name),
  );
}

export function deletePushSourceCommand(authz: AuthzContext, collectionSlug: string, slug: string) {
  authz.require("update", "Source");
  return withAudit(
    {
      action: "admin.data_source.delete",
      ...actorFields(authz),
      targetType: "data_source",
      params: { collectionSlug, slug },
    },
    () => deletePushDataSourceInCollection(collectionSlug, slug),
  );
}

export function captureDocumentCommand(
  authz: AuthzContext,
  collectionSlug: string,
  input: CaptureDocument,
) {
  authz.require("update", "Source");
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
  authz.require("update", "Source");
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

export function deleteSourceStandaloneCommand(authz: AuthzContext, sourceId: string) {
  authz.require("update", "Source");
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

export function unlinkSourceCommand(authz: AuthzContext, collectionSlug: string, sourceId: string) {
  authz.require("update", "Source");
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

export function updateSourceCommand(
  authz: AuthzContext,
  collectionSlug: string,
  sourceId: string,
  input: CrawlSourceUpdate,
) {
  authz.require("update", "Source");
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

export function syncRobotsCommand(authz: AuthzContext, sourceId: string) {
  authz.require("update", "Source");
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
  authz.require("update", "Source");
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

export function pauseSourceCommand(authz: AuthzContext, sourceId: string) {
  authz.require("update", "Source");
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

export function resumeSourceCommand(authz: AuthzContext, sourceId: string) {
  authz.require("update", "Source");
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

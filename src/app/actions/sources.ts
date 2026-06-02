"use server";

import { revalidatePath } from "next/cache";
import { requireCan } from "@/lib/auth/authz";
import {
  CrawlSourceCreateSchema,
  CrawlSourceUpdateSchema,
  LinkExistingSourceSchema,
  SubScopeCreateSchema,
} from "@/lib/schemas/crawl-source";
import { PushSourceCreateSchema } from "@/lib/schemas/data-source";
import { CrawlSourcePreviewInputSchema } from "@/lib/schemas/crawl-source-preview";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { crawlSource, sourceDocument } from "@/lib/db/schema";
import { countSitemapUrlsUnderPrefix } from "@/lib/sources/sitemap-urls";
import { normalizeForLookup } from "@/lib/sources/normalize-url";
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
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import {
  cancelRun,
  enqueueRun,
  listRunPagesForRun,
  listRunsForSource,
  liveRunsAggregate,
  runCostsForRuns,
  runPageCountsForRuns,
} from "@/lib/sources/crawl-runs";
import { previewCrawlSource } from "@/lib/crawler/preview";
import { withAudit } from "@/lib/audit/audited";
import {
  isOpenEplatformMetadata,
  OpenEplatformPageMetadataSchema,
  type OpenEplatformOverview,
} from "@/lib/crawler/open-eplatform/types";
import {
  findMunicipalityByUrl,
  searchMunicipalities,
} from "@/lib/crawler/open-eplatform/municipalities";

export async function listSourcesAction(collectionSlug: string) {
  await requireCan("read", "Source");
  return listCrawlSourcesForCollection(collectionSlug);
}

export async function createSourceAction(collectionSlug: string, input: unknown) {
  await requireCan("update", "Source");
  const parsed = CrawlSourceCreateSchema.parse(input);
  return withAudit(
    {
      action: "admin.crawl_source.create",
      targetType: "crawl_source",
      params: { collectionSlug, ...parsed },
    },
    async () => {
      const { source } = await createCrawlSourceForCollection(collectionSlug, parsed);
      revalidatePath(`/collections/${collectionSlug}`);
      revalidatePath("/crawls");
      return source;
    },
  );
}

/**
 * Create a sub-scope: link an existing crawl to `targetCollectionSlug` for a
 * narrower URL prefix, reusing the parent's already-fetched pages instead of
 * running a second crawl. Used from the "Add source" dialog when scope-check
 * detects an ancestor crawl already covers the typed URL.
 */
export async function createSubScopeAction(targetCollectionSlug: string, input: unknown) {
  await requireCan("update", "Source");
  const parsed = SubScopeCreateSchema.parse(input);
  return withAudit(
    {
      action: "admin.crawl_source.create",
      targetType: "crawl_source",
      targetId: parsed.parentCrawlSourceId,
      params: { subtype: "sub-scope", targetCollectionSlug, ...parsed },
    },
    async () => {
      const result = await createSubScopeForCollection(targetCollectionSlug, parsed);
      revalidatePath(`/collections/${targetCollectionSlug}`);
      revalidatePath("/crawls");
      revalidatePath(`/crawls/${parsed.parentCrawlSourceId}`);
      return result;
    },
  );
}

/**
 * Link an existing crawl source to `collectionSlug` as a whole-site member.
 * Used from the collection "Add source" dialog's "existing source" tab, where
 * the operator browses sources already in the deployment instead of typing a
 * URL. Reuses whatever the source has already indexed.
 */
export async function linkExistingSourceAction(collectionSlug: string, input: unknown) {
  await requireCan("update", "Source");
  const parsed = LinkExistingSourceSchema.parse(input);
  return withAudit(
    {
      action: "admin.crawl_source.update",
      targetType: "crawl_source",
      targetId: parsed.crawlSourceId,
      params: { subtype: "link-existing", collectionSlug, ...parsed },
    },
    async () => {
      const result = await linkExistingCrawlSourceToCollection(
        collectionSlug,
        parsed.crawlSourceId,
      );
      revalidatePath(`/collections/${collectionSlug}`);
      revalidatePath("/crawls");
      revalidatePath(`/crawls/${parsed.crawlSourceId}`);
      return result;
    },
  );
}

/**
 * Link one source to several collections at once — the inverse direction,
 * driven from the source detail page where the operator picks which
 * collections should consume this crawl. Each link reconciles independently;
 * already-linked collections are harmless no-ops.
 */
export async function linkSourceToCollectionsAction(sourceId: string, collectionSlugs: string[]) {
  await requireCan("update", "Source");
  const slugs = [...new Set(collectionSlugs.filter((s) => typeof s === "string" && s.length > 0))];
  if (slugs.length === 0) throw new Error("No collections selected");
  return withAudit(
    {
      action: "admin.crawl_source.update",
      targetType: "crawl_source",
      targetId: sourceId,
      params: { subtype: "link-existing", collectionSlugs: slugs },
    },
    async () => {
      let linked = 0;
      for (const slug of slugs) {
        const result = await linkExistingCrawlSourceToCollection(slug, sourceId);
        if (!result.alreadyLinked) linked += 1;
        revalidatePath(`/collections/${slug}`);
      }
      revalidatePath(`/crawls/${sourceId}`);
      revalidatePath("/crawls");
      return { linked };
    },
  );
}

/**
 * Crawl sources NOT yet linked to `collectionSlug` — the candidate list for
 * the collection dialog's "existing source" picker. Carries each source's
 * other collection links + 30-day cost so the picker can show context.
 */
export async function listLinkableSourcesAction(collectionSlug: string) {
  await requireCan("read", "Source");
  const all = await listAllCrawlSources();
  return all.filter((s) => !s.collections.some((c) => c.slug === collectionSlug));
}

/**
 * How many of a sitemap crawl's URLs fall under `pathPrefix`. Lets the
 * add-source dialog show real coverage for a sub-scope even when the parent
 * is only partially indexed — `scope-check`'s `pagesUnderPrefix` counts
 * already-fetched documents, which under-reports a partial crawl.
 *
 * Reads the URL set the crawl persisted (`sitemap_url`) — an instant indexed
 * prefix-count, not a re-fetch of the whole site sitemap. Returns null for a
 * non-sitemap crawl, an invalid URL, or a source that hasn't stored its sitemap
 * yet (i.e. hasn't run since persistence landed — coverage is simply unknown).
 */
export async function sitemapCoverageAction(
  ancestorSourceId: string,
  pathPrefix: string,
): Promise<{ sitemapUrlsUnderPrefix: number } | null> {
  await requireCan("read", "Source");
  const [src] = await db
    .select({ url: crawlSource.url, crawlType: crawlSource.crawlType })
    .from(crawlSource)
    .where(eq(crawlSource.id, ancestorSourceId))
    .limit(1);
  if (!src || src.crawlType !== "sitemap") return null;

  // Normalize the prefix to the parent's origin so it matches stored URLs (the
  // crawl persists them under the parent's host; the operator may type www/apex).
  const typed = normalizeForLookup(pathPrefix);
  if (!typed) return null;
  let parentOrigin: string;
  try {
    parentOrigin = new URL(src.url).origin;
  } catch {
    return null;
  }
  const prefix = `${parentOrigin}${typed.pathname}`;

  const { total, underPrefix } = await countSitemapUrlsUnderPrefix(ancestorSourceId, prefix);
  if (total === 0) return null;
  return { sitemapUrlsUnderPrefix: underPrefix };
}

export async function createPushSourceAction(collectionSlug: string, input: unknown) {
  await requireCan("update", "Source");
  const parsed = PushSourceCreateSchema.parse(input);
  return withAudit(
    {
      action: "admin.data_source.create",
      targetType: "data_source",
      params: { collectionSlug, ...parsed },
    },
    async () => {
      const source = await createPushDataSourceForCollection(collectionSlug, parsed);
      revalidatePath(`/collections/${collectionSlug}`);
      return source;
    },
  );
}

/**
 * Create a CrawlSource without a collection link — inert until linked.
 * Used from the "Add source" dialog on `/crawls` when the operator picks
 * "Ingen samling" / "No collection" to set up a crawl for future use.
 */
export async function createOrphanSourceAction(input: unknown) {
  await requireCan("update", "Source");
  const parsed = CrawlSourceCreateSchema.parse(input);
  return withAudit(
    {
      action: "admin.crawl_source.create",
      targetType: "crawl_source",
      params: { subtype: "orphan", ...parsed },
    },
    async () => {
      const { source } = await createOrphanCrawlSource(parsed);
      revalidatePath("/crawls");
      return source;
    },
  );
}

export async function deleteSourceAction(collectionSlug: string, sourceId: string) {
  await requireCan("update", "Source");
  return withAudit(
    {
      action: "admin.crawl_source.delete",
      targetType: "crawl_source",
      targetId: sourceId,
      params: { collectionSlug, sourceId },
    },
    async () => {
      const result = await deleteCrawlSource(sourceId);
      revalidatePath(`/collections/${collectionSlug}`);
      return result;
    },
  );
}

export async function deleteSourceStandaloneAction(sourceId: string) {
  await requireCan("update", "Source");
  return withAudit(
    {
      action: "admin.crawl_source.delete",
      targetType: "crawl_source",
      targetId: sourceId,
      params: { sourceId },
    },
    async () => {
      const result = await deleteCrawlSource(sourceId);
      revalidatePath("/crawls");
      return result;
    },
  );
}

/**
 * "Remove from this collection." Unlinks; if no Collection still references
 * the source after the unlink, fully deletes it (cascades pages, runs,
 * embeddings + cancels the scheduler).
 */
export async function unlinkSourceAction(collectionSlug: string, sourceId: string) {
  await requireCan("update", "Source");
  return withAudit(
    {
      action: "admin.crawl_source.update",
      targetType: "crawl_source",
      targetId: sourceId,
      params: { subtype: "unlink", collectionSlug, sourceId },
    },
    async () => {
      const result = await unlinkSourceFromCollection(collectionSlug, sourceId);
      revalidatePath(`/collections/${collectionSlug}`);
      return result;
    },
  );
}

export async function updateSourceAction(collectionSlug: string, sourceId: string, input: unknown) {
  await requireCan("update", "Source");
  const parsed = CrawlSourceUpdateSchema.parse(input);
  return withAudit(
    {
      action: "admin.crawl_source.update",
      targetType: "crawl_source",
      targetId: sourceId,
      params: { collectionSlug, ...parsed },
    },
    async () => {
      const updated = await updateCrawlSource(sourceId, parsed);
      if (!updated) throw new Error(`source ${sourceId} not found`);
      revalidatePath(`/collections/${collectionSlug}`);
      return updated;
    },
  );
}

export async function syncRobotsAction(sourceId: string) {
  await requireCan("update", "Source");
  return withAudit(
    {
      action: "admin.crawl_source.update",
      targetType: "crawl_source",
      targetId: sourceId,
      params: { subtype: "robots-sync", sourceId },
    },
    async () => {
      const snapshot = await syncRobotsForSource(sourceId);
      if (!snapshot) throw new Error(`source ${sourceId} not found`);
      revalidatePath(`/crawls/${sourceId}`);
      return snapshot;
    },
  );
}

export async function previewSourceAction(input: unknown) {
  await requireCan("update", "Source");
  const parsed = CrawlSourcePreviewInputSchema.parse(input);
  return previewCrawlSource(parsed);
}

/**
 * Autocomplete for the "Add source" form when the operator picks the
 * `open_eplatform` crawl type. Backed by the static SKL registry at
 * `data/swedish-municipalities.json` — empty list = registry hasn't been
 * generated yet (run `bun run update:municipalities`).
 */
export async function searchMunicipalitiesAction(query: string) {
  await requireCan("update", "Source");
  if (typeof query !== "string") return [];
  return searchMunicipalities(query, 8);
}

/**
 * Reverse lookup for the "Add source" form: if the operator types a URL
 * directly (skipping the muni dropdown), we still want the muni name to
 * fall in place. Returns null when the URL's host doesn't match anything
 * in the static registry.
 */
export async function lookupMunicipalityByUrlAction(url: string) {
  await requireCan("update", "Source");
  if (typeof url !== "string" || !url) return null;
  return findMunicipalityByUrl(url);
}

export async function triggerRunAction(
  collectionSlug: string,
  sourceId: string,
  opts: { force?: boolean } = {},
) {
  await requireCan("update", "Source");
  const source = await loadCrawlSourceInCollection(collectionSlug, sourceId);
  if (!source) throw new Error(`source ${sourceId} not in collection ${collectionSlug}`);
  if (source.paused) throw new Error("Source is paused");
  const run = await enqueueRun(source.id, { force: opts.force });
  if (!run) throw new Error("A run is already queued or in progress");
  revalidatePath(`/collections/${collectionSlug}`);
  return run;
}

export async function listRunsAction(sourceId: string) {
  await requireCan("read", "Source");
  return listRunsForSource(sourceId);
}

export async function listRunsWithCountsAction(sourceId: string) {
  await requireCan("read", "Source");
  const runs = await listRunsForSource(sourceId);
  const ids = runs.map((r) => r.id);
  const [counts, costs] = await Promise.all([runPageCountsForRuns(ids), runCostsForRuns(ids)]);
  return runs.map((r) => ({
    ...r,
    counts: counts.get(r.id) ?? null,
    cost: costs.get(r.id) ?? null,
  }));
}

export async function liveRunsAggregateAction() {
  await requireCan("read", "Source");
  return liveRunsAggregate();
}

export async function listRunPagesAction(runId: string) {
  await requireCan("read", "Source");
  return listRunPagesForRun(runId);
}

export type PagePreviewContent = {
  rawText: string;
  /** Open ePlatform overview metadata when the page has it; null otherwise. */
  overview: OpenEplatformOverview | null;
};

export async function getPageContentAction(
  sourceDocumentId: string,
): Promise<PagePreviewContent | null> {
  await requireCan("read", "Source");
  const [row] = await db
    .select({ rawText: sourceDocument.rawText, metadata: sourceDocument.metadata })
    .from(sourceDocument)
    .where(eq(sourceDocument.id, sourceDocumentId))
    .limit(1);
  if (!row) return null;
  // Parse defensively — the jsonb column accepts arbitrary shapes and we
  // only want to surface a typed overview block when the page is actually
  // an Open ePlatform record.
  let overview: OpenEplatformOverview | null = null;
  if (isOpenEplatformMetadata(row.metadata)) {
    const parsed = OpenEplatformPageMetadataSchema.safeParse(row.metadata);
    if (parsed.success) overview = parsed.data.overview;
  }
  return { rawText: row.rawText, overview };
}

export async function cancelRunAction(runId: string) {
  await requireCan("update", "Source");
  return withAudit(
    {
      action: "admin.crawl_run.cancel",
      targetType: "crawl_run",
      targetId: runId,
      params: { runId },
    },
    async () => {
      const result = await cancelRun(runId);
      if (result === "not-found") throw new Error("Run not found");
      if (result === "not-cancellable") throw new Error("Run is not queued or running");
      revalidatePath("/crawls");
      return result;
    },
  );
}

export async function pauseSourceAction(sourceId: string) {
  await requireCan("update", "Source");
  return withAudit(
    {
      action: "admin.crawl_source.pause",
      targetType: "crawl_source",
      targetId: sourceId,
      params: { sourceId },
    },
    async () => {
      const result = await pauseSource(sourceId);
      if (!result) throw new Error("Source not found");
      revalidatePath("/crawls");
      return result;
    },
  );
}

export async function resumeSourceAction(sourceId: string) {
  await requireCan("update", "Source");
  return withAudit(
    {
      action: "admin.crawl_source.resume",
      targetType: "crawl_source",
      targetId: sourceId,
      params: { sourceId },
    },
    async () => {
      const result = await resumeSource(sourceId);
      if (!result) throw new Error("Source not found");
      revalidatePath("/crawls");
      return result;
    },
  );
}

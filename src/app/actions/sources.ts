"use server";

import { revalidatePath } from "next/cache";
import { authzFromSession, requireCan } from "@/lib/auth/authz";
import { CrawlSourcePreviewInputSchema } from "@/lib/schemas/crawl-source-preview";
import {
  CrawlSourceCreateSchema,
  CrawlSourceUpdateSchema,
  LinkExistingSourceSchema,
  SubScopeCreateSchema,
} from "@/lib/schemas/crawl-source";
import { PushSourceCreateSchema } from "@/lib/schemas/data-source";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { crawlSource, sourceDocument } from "@/lib/db/schema";
import { countSitemapUrlsUnderPrefix } from "@/lib/sources/sitemap-urls";
import { normalizeForLookup } from "@/lib/sources/normalize-url";
import { previewCrawlSource } from "@/lib/crawler/preview";
import {
  isOpenEplatformMetadata,
  OpenEplatformPageMetadataSchema,
  type OpenEplatformOverview,
} from "@/lib/crawler/open-eplatform/types";
import {
  findMunicipalityByUrl,
  searchMunicipalities,
} from "@/lib/crawler/open-eplatform/municipalities";
import {
  cancelRunCommand,
  createOrphanSourceCommand,
  createPushSourceCommand,
  createSourceCommand,
  createSubScopeCommand,
  deletePushSourceCommand,
  deleteSourceStandaloneCommand,
  linkExistingSourceCommand,
  linkSourceToCollectionsCommand,
  listLinkableSourcesCommand,
  listPushDocumentsCommand,
  listPushSourcesCommand,
  listRunPagesCommand,
  listRunsCommand,
  listRunsWithCountsCommand,
  listSourcesCommand,
  liveRunsAggregateCommand,
  loadPushSourceCommand,
  pauseSourceCommand,
  resumeSourceCommand,
  retryFailedPushDocumentsCommand,
  setPushSourcePausedCommand,
  syncRobotsCommand,
  triggerRunCommand,
  unlinkSourceCommand,
  updateSourceCommand,
} from "@/lib/commands/sources";
import type { ListPushDocumentsOptions } from "@/lib/data-sources/documents";

export async function listSourcesAction(collectionSlug: string) {
  return listSourcesCommand(await authzFromSession(), collectionSlug);
}

export async function createSourceAction(collectionSlug: string, input: unknown) {
  const source = await createSourceCommand(
    await authzFromSession(),
    collectionSlug,
    CrawlSourceCreateSchema.parse(input),
  );
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/crawls");
  return source;
}

/**
 * Create a sub-scope: link an existing crawl to `targetCollectionSlug` for a
 * narrower URL prefix, reusing the parent's already-fetched pages instead of
 * running a second crawl. Used from the "Add source" dialog when scope-check
 * detects an ancestor crawl already covers the typed URL.
 */
export async function createSubScopeAction(targetCollectionSlug: string, input: unknown) {
  const result = await createSubScopeCommand(
    await authzFromSession(),
    targetCollectionSlug,
    SubScopeCreateSchema.parse(input),
  );
  revalidatePath(`/collections/${targetCollectionSlug}`);
  revalidatePath("/crawls");
  return result;
}

/**
 * Link an existing crawl source to `collectionSlug` as a whole-site member.
 * Used from the collection "Add source" dialog's "existing source" tab, where
 * the operator browses sources already in the deployment instead of typing a
 * URL. Reuses whatever the source has already indexed.
 */
export async function linkExistingSourceAction(collectionSlug: string, input: unknown) {
  const result = await linkExistingSourceCommand(
    await authzFromSession(),
    collectionSlug,
    LinkExistingSourceSchema.parse(input),
  );
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/crawls");
  return result;
}

/**
 * Link one source to several collections at once — the inverse direction,
 * driven from the source detail page where the operator picks which
 * collections should consume this crawl. Each link reconciles independently;
 * already-linked collections are harmless no-ops.
 */
export async function linkSourceToCollectionsAction(sourceId: string, collectionSlugs: string[]) {
  const result = await linkSourceToCollectionsCommand(
    await authzFromSession(),
    sourceId,
    collectionSlugs,
  );
  for (const slug of result.slugs) revalidatePath(`/collections/${slug}`);
  revalidatePath(`/crawls/${sourceId}`);
  revalidatePath("/crawls");
  return { linked: result.linked };
}

/**
 * Crawl sources NOT yet linked to `collectionSlug` — the candidate list for
 * the collection dialog's "existing source" picker. Carries each source's
 * other collection links + 30-day cost so the picker can show context.
 */
export async function listLinkableSourcesAction(collectionSlug: string) {
  return listLinkableSourcesCommand(await authzFromSession(), collectionSlug);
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
  const source = await createPushSourceCommand(
    await authzFromSession(),
    collectionSlug,
    PushSourceCreateSchema.parse(input),
  );
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/sources/push");
  revalidatePath("/sources");
  return source;
}

export async function listPushSourcesAction() {
  return listPushSourcesCommand(await authzFromSession());
}

export async function loadPushSourceAction(id: string) {
  return loadPushSourceCommand(await authzFromSession(), id);
}

export async function listPushDocumentsAction(id: string, opts: ListPushDocumentsOptions) {
  return listPushDocumentsCommand(await authzFromSession(), id, opts);
}

export async function setPushSourcePausedAction(id: string, paused: boolean) {
  const result = await setPushSourcePausedCommand(await authzFromSession(), id, paused);
  revalidatePath(`/sources/push/${id}`);
  revalidatePath("/sources/push");
  return result;
}

export async function retryFailedPushDocumentsAction(id: string) {
  const result = await retryFailedPushDocumentsCommand(await authzFromSession(), id);
  revalidatePath(`/sources/push/${id}`);
  return result;
}

export async function deletePushSourceAction(id: string) {
  const result = await deletePushSourceCommand(await authzFromSession(), id);
  revalidatePath("/sources/push");
  revalidatePath("/sources");
  return result;
}

/**
 * Create a CrawlSource without a collection link — inert until linked.
 * Used from the "Add source" dialog on `/crawls` when the operator picks
 * "Ingen kunskapsyta" / "No knowledge space" to set up a crawl for future use.
 */
export async function createOrphanSourceAction(input: unknown) {
  const source = await createOrphanSourceCommand(
    await authzFromSession(),
    CrawlSourceCreateSchema.parse(input),
  );
  revalidatePath("/crawls");
  return source;
}

export async function deleteSourceStandaloneAction(sourceId: string) {
  const result = await deleteSourceStandaloneCommand(await authzFromSession(), sourceId);
  revalidatePath("/crawls");
  return result;
}

/**
 * "Remove from this collection." Unlinks; if no Collection still references
 * the source after the unlink, fully deletes it (cascades pages, runs,
 * embeddings + cancels the scheduler).
 */
export async function unlinkSourceAction(collectionSlug: string, sourceId: string) {
  const result = await unlinkSourceCommand(await authzFromSession(), collectionSlug, sourceId);
  revalidatePath(`/collections/${collectionSlug}`);
  return result;
}

export async function updateSourceAction(collectionSlug: string, sourceId: string, input: unknown) {
  const updated = await updateSourceCommand(
    await authzFromSession(),
    collectionSlug,
    sourceId,
    CrawlSourceUpdateSchema.parse(input),
  );
  revalidatePath(`/collections/${collectionSlug}`);
  return updated;
}

export async function syncRobotsAction(sourceId: string) {
  const snapshot = await syncRobotsCommand(await authzFromSession(), sourceId);
  revalidatePath(`/crawls/${sourceId}`);
  return snapshot;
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
  const run = await triggerRunCommand(await authzFromSession(), collectionSlug, sourceId, opts);
  revalidatePath(`/collections/${collectionSlug}`);
  return run;
}

export async function listRunsAction(sourceId: string) {
  return listRunsCommand(await authzFromSession(), sourceId);
}

export async function listRunsWithCountsAction(sourceId: string) {
  return listRunsWithCountsCommand(await authzFromSession(), sourceId);
}

export async function liveRunsAggregateAction() {
  return liveRunsAggregateCommand(await authzFromSession());
}

export async function listRunPagesAction(runId: string) {
  return listRunPagesCommand(await authzFromSession(), runId);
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
  const result = await cancelRunCommand(await authzFromSession(), runId);
  revalidatePath("/crawls");
  return result;
}

export async function pauseSourceAction(sourceId: string) {
  const result = await pauseSourceCommand(await authzFromSession(), sourceId);
  revalidatePath("/crawls");
  return result;
}

export async function resumeSourceAction(sourceId: string) {
  const result = await resumeSourceCommand(await authzFromSession(), sourceId);
  revalidatePath("/crawls");
  return result;
}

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
  listLinkableSourcesCommand,
  listRunPagesCommand,
  listRunsCommand,
  listRunsWithCountsCommand,
  listSourcesCommand,
  liveRunsAggregateCommand,
  pauseSourceCommand,
  resumeSourceCommand,
  syncRobotsCommand,
  triggerRunCommand,
} from "@/lib/commands/sources";
import { stageWorkingDraftCommand } from "@/lib/commands/config-versions";
import { canonicalizeSourceUrl } from "@/lib/crawler/canonical-url";
import { slugFromName } from "@/lib/data-sources/data-sources";
import type { SpecCrawlSource } from "@/lib/config-engine/spec";
import type { SecretRef } from "@/lib/config-engine/secret-ref";
import {
  addCrawlSource,
  addCrawlSubScope,
  addDataSource,
  linkCrawlSourceToCollections,
  removeCrawlSource,
  unlinkCrawlSourceFromCollection,
  updateCrawlSourceFields,
} from "@/lib/config-engine/transforms";

// Crawl sources author through the working draft (config is the sole writer):
// create / link / sub-scope / unlink / edit / delete all stage a transform of the
// document. Runtime actions (trigger/cancel/pause/resume a run, sync robots,
// preview, municipality lookups) and reads stay direct. The new-source URL is
// canonicalized before staging so the persisted document holds the same url the
// engine would mint, keeping export → plan a no-op. basic-auth never enters the
// document: the typed password is dropped for an env SecretRef placeholder
// (resolved at promote), mirroring export.

async function sourceUrlById(id: string): Promise<string> {
  const [row] = await db
    .select({ url: crawlSource.url })
    .from(crawlSource)
    .where(eq(crawlSource.id, id))
    .limit(1);
  if (!row) throw new Error(`crawl source ${id} not found`);
  return row.url;
}

function httpPasswordRef(url: string): SecretRef {
  return { from: "env", var: `${url.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}_HTTP_PASSWORD` };
}

// Build the membership-free spec fields from a create payload: canonicalize the
// url and swap the typed basic-auth password for an env SecretRef placeholder.
async function toSpecSourceBase(
  input: unknown,
): Promise<Omit<SpecCrawlSource, "collections" | "subScopes" | "runOnCreate">> {
  const { httpAuth, url: rawUrl, ...rest } = CrawlSourceCreateSchema.parse(input);
  const url = await canonicalizeSourceUrl(rawUrl);
  const auth =
    httpAuth == null ? httpAuth : { user: httpAuth.user, passwordRef: httpPasswordRef(url) };
  return { ...rest, url, ...(auth !== undefined ? { httpAuth: auth } : {}) };
}

export async function listSourcesAction(collectionSlug: string) {
  return listSourcesCommand(await authzFromSession(), collectionSlug);
}

export async function createSourceAction(
  collectionSlug: string,
  input: unknown,
  opts: { runOnCreate?: boolean } = {},
) {
  const base = await toSpecSourceBase(input);
  const entry: SpecCrawlSource = {
    ...base,
    collections: [collectionSlug],
    subScopes: [],
    // The wizard's "crawl now" toggle: enqueue once at promote (never on
    // re-apply — the adapter only honors runOnCreate on create).
    runOnCreate: opts.runOnCreate ?? false,
  };
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    addCrawlSource(spec, entry),
  );
  revalidatePath("/", "layout");
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/crawls");
  return res;
}

/**
 * Create a sub-scope: link an existing crawl to `targetCollectionSlug` for a
 * narrower URL prefix, reusing the parent's already-fetched pages instead of
 * running a second crawl. Used from the "Add source" dialog when scope-check
 * detects an ancestor crawl already covers the typed URL.
 */
export async function createSubScopeAction(targetCollectionSlug: string, input: unknown) {
  const { parentCrawlSourceId, pathPrefix } = SubScopeCreateSchema.parse(input);
  const url = await sourceUrlById(parentCrawlSourceId);
  // Normalize to the parent's origin + pathname — the exact prefix the engine
  // stores — so the staged document round-trips to a no-op plan.
  const typed = normalizeForLookup(pathPrefix);
  if (!typed) throw new Error(`invalid sub-scope URL: ${pathPrefix}`);
  const normalizedPrefix = `${new URL(url).origin}${typed.pathname}`;
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    addCrawlSubScope(spec, url, { collection: targetCollectionSlug, pathPrefix: normalizedPrefix }),
  );
  revalidatePath("/", "layout");
  revalidatePath(`/collections/${targetCollectionSlug}`);
  revalidatePath("/crawls");
  return res;
}

/**
 * Link an existing crawl source to `collectionSlug` as a whole-site member.
 * Used from the collection "Add source" dialog's "existing source" tab, where
 * the operator browses sources already in the deployment instead of typing a
 * URL. Reuses whatever the source has already indexed.
 */
export async function linkExistingSourceAction(collectionSlug: string, input: unknown) {
  const { crawlSourceId } = LinkExistingSourceSchema.parse(input);
  const url = await sourceUrlById(crawlSourceId);
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    linkCrawlSourceToCollections(spec, url, [collectionSlug]),
  );
  revalidatePath("/", "layout");
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/crawls");
  return res;
}

/**
 * Link one source to several collections at once — the inverse direction,
 * driven from the source detail page where the operator picks which
 * collections should consume this crawl. Each link reconciles independently;
 * already-linked collections are harmless no-ops.
 */
export async function linkSourceToCollectionsAction(sourceId: string, collectionSlugs: string[]) {
  const url = await sourceUrlById(sourceId);
  await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    linkCrawlSourceToCollections(spec, url, collectionSlugs),
  );
  revalidatePath("/", "layout");
  for (const slug of collectionSlugs) revalidatePath(`/collections/${slug}`);
  revalidatePath(`/crawls/${sourceId}`);
  revalidatePath("/crawls");
  return { linked: collectionSlugs.length };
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
  const parsed = PushSourceCreateSchema.parse(input);
  // Resolve the slug now (the same derivation the engine uses) so the staged
  // document carries the stable key apply will write.
  const slug = parsed.slug ?? slugFromName(parsed.name);
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    addDataSource(spec, { collection: collectionSlug, slug, name: parsed.name }),
  );
  revalidatePath("/", "layout");
  revalidatePath(`/collections/${collectionSlug}`);
  return res;
}

/**
 * Create a CrawlSource without a collection link — inert until linked.
 * Used from the "Add source" dialog on `/crawls` when the operator picks
 * "Ingen samling" / "No collection" to set up a crawl for future use.
 */
export async function createOrphanSourceAction(input: unknown) {
  const base = await toSpecSourceBase(input);
  const entry: SpecCrawlSource = { ...base, collections: [], subScopes: [] };
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    addCrawlSource(spec, entry),
  );
  revalidatePath("/", "layout");
  revalidatePath("/crawls");
  return res;
}

export async function deleteSourceStandaloneAction(sourceId: string) {
  const url = await sourceUrlById(sourceId);
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    removeCrawlSource(spec, url),
  );
  revalidatePath("/", "layout");
  revalidatePath("/crawls");
  return res;
}

/**
 * "Remove from this collection." Unlinks; if no Collection still references
 * the source after the unlink, fully deletes it (cascades pages, runs,
 * embeddings + cancels the scheduler).
 */
export async function unlinkSourceAction(collectionSlug: string, sourceId: string) {
  const url = await sourceUrlById(sourceId);
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    unlinkCrawlSourceFromCollection(spec, url, collectionSlug),
  );
  revalidatePath("/", "layout");
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/crawls");
  return res;
}

export async function updateSourceAction(collectionSlug: string, sourceId: string, input: unknown) {
  const { url: _ignoredUrl, httpAuth, ...rest } = CrawlSourceUpdateSchema.parse(input);
  const url = await sourceUrlById(sourceId);
  // url is the immutable natural key — never patched. basic-auth follows the
  // create rule: a typed password is dropped for an env placeholder; null clears.
  const patch: Partial<Omit<SpecCrawlSource, "url" | "collections" | "subScopes">> = {
    ...rest,
    ...(httpAuth === undefined
      ? {}
      : {
          httpAuth:
            httpAuth === null ? null : { user: httpAuth.user, passwordRef: httpPasswordRef(url) },
        }),
  };
  const res = await stageWorkingDraftCommand(await authzFromSession(), (spec) =>
    updateCrawlSourceFields(spec, url, patch),
  );
  revalidatePath("/", "layout");
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/crawls");
  return res;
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

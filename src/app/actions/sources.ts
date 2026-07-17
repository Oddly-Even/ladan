"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { authzFromSession, requireCan } from "@/lib/auth/authz";
import { CrawlSourcePreviewInputSchema } from "@/lib/schemas/crawl-source-preview";
import {
  CrawlPageDeleteSchema,
  CrawlSourceCreateSchema,
  CrawlSourceUpdateSchema,
  LinkExistingSourceSchema,
  SubScopeCreateSchema,
} from "@/lib/schemas/crawl-source";
import {
  CuratedDocDeleteSchema,
  CuratedDocRenameSchema,
  CuratedDocUpsertSchema,
  CuratedSourceCreateSchema,
  DatasetCadenceUpdateSchema,
  DatasetSourceCreateSchema,
  PushSourceCreateSchema,
  SetSourceAuthorityTierSchema,
  SetSourceSensitivitySchema,
  UpdateDatasetSourceSchema,
} from "@/lib/schemas/data-source";
import {
  createCuratedSourceCommand,
  deleteCuratedDocCommand,
  deleteCuratedSourceCommand,
  getCuratedDocCommand,
  listCuratedDocsCommand,
  renameCuratedDocCommand,
  upsertCuratedDocCommand,
} from "@/lib/commands/curated";
import { InstallCatalogSourceSchema } from "@/lib/schemas/source-catalog";
import { BulkSourceCatalogSchema } from "@/lib/schemas/source-bulk";
import { bulkSourceCatalogCommand } from "@/lib/commands/source-bulk";
import {
  installCatalogSourceCommand,
  loadDatasetSourceForEditCommand,
  updateDatasetSourceConfigCommand,
} from "@/lib/commands/source-catalog";
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { crawlSource, sourceDocument } from "@/lib/db/schema";
import { PII_KINDS, type PiiKind, type PiiMatches } from "@/lib/pii/kinds";
import {
  buildSnippet,
  findFirstOccurrence,
  nearestSectionLabel,
  type PiiSnippet,
} from "@/lib/pii/occurrences";
import { countSitemapUrlsUnderPrefix } from "@/lib/sources/sitemap-urls";
import { normalizeForLookup } from "@/lib/sources/normalize-url";
import {
  previewCrawlSource,
  isOpenEplatformMetadata,
  OpenEplatformPageMetadataSchema,
  type OpenEplatformOverview,
} from "@oddly-even/kravla";
import { crawlerRuntime } from "@/lib/crawler-runtime";
import { findMunicipalityByUrl, searchMunicipalities } from "@/lib/municipalities";
import {
  cancelRunCommand,
  createOrphanSourceCommand,
  createPushSourceCommand,
  createSourceCommand,
  createSubScopeCommand,
  deleteCrawledPageCommand,
  deletePushSourceCommand,
  deleteSourceStandaloneCommand,
  linkExistingSourceCommand,
  linkSourceToCollectionsCommand,
  listLinkableSourcesCommand,
  listPushDocumentsCommand,
  listPushSourcesCommand,
  createDatasetSourceCommand,
  deleteDatasetSourceCommand,
  setDatasetSourceCadenceCommand,
  setDatasetSourcePausedCommand,
  triggerDatasetPullCommand,
  listRunPagesCommand,
  listRunsCommand,
  listRunsWithCountsCommand,
  listSourcesCommand,
  liveRunsAggregateCommand,
  loadPushSourceCommand,
  pauseSourceCommand,
  pushSourceProgressCommand,
  resumeSourceCommand,
  retryFailedPushDocumentsCommand,
  setPushSourcePausedCommand,
  setDataSourceContentTagsCommand,
  setDataSourceTagsCommand,
  setSourceAuthorityTierCommand,
  setSourceContentTagsCommand,
  setSourceSensitivityCommand,
  setSourceTagsCommand,
  syncRobotsCommand,
  triggerRunCommand,
  unlinkSourceCommand,
  updateSourceCommand,
} from "@/lib/commands/sources";
import { runBulk, type BulkResult } from "@/lib/commands/bulk";
import type { ListPushDocumentsOptions } from "@/lib/data-sources/documents";

/**
 * A collection's source set renders on the service surfaces too (the builder's
 * connected-sources list, the detail page's source mix, the publish gate) —
 * purge the whole /services segment so returning there after a source
 * mutation is never stale. Cheap: those pages are force-dynamic anyway.
 */
function revalidateServiceSurfaces() {
  revalidatePath("/services", "layout");
}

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
  revalidateServiceSurfaces();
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
  revalidateServiceSurfaces();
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
  revalidateServiceSurfaces();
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
  revalidateServiceSurfaces();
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
  revalidateServiceSurfaces();
  return source;
}

export async function listPushSourcesAction() {
  return listPushSourcesCommand(await authzFromSession());
}

export async function loadPushSourceAction(id: string) {
  return loadPushSourceCommand(await authzFromSession(), id);
}

export async function pushSourceProgressAction(id: string) {
  return pushSourceProgressCommand(await authzFromSession(), id);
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
  revalidateServiceSurfaces();
  return result;
}

export async function createDatasetSourceAction(collectionSlug: string, input: unknown) {
  const source = await createDatasetSourceCommand(
    await authzFromSession(),
    collectionSlug,
    DatasetSourceCreateSchema.parse(input),
  );
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/sources");
  revalidatePath("/open-data");
  revalidateServiceSurfaces();
  return source;
}

export async function loadDatasetSourceForEditAction(id: string) {
  return loadDatasetSourceForEditCommand(await authzFromSession(), id);
}

export async function updateDatasetSourceAction(input: unknown, collectionSlug: string) {
  const parsed = UpdateDatasetSourceSchema.parse(input);
  const result = await updateDatasetSourceConfigCommand(await authzFromSession(), parsed);
  revalidatePath("/open-data");
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/sources");
  revalidatePath(`/sources/dataset/${parsed.id}`);
  return result;
}

export async function triggerDatasetPullAction(id: string, collectionSlug: string) {
  const result = await triggerDatasetPullCommand(await authzFromSession(), id);
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/open-data");
  revalidatePath("/sources");
  revalidatePath(`/sources/dataset/${id}`);
  return result;
}

export async function setDatasetSourcePausedAction(
  id: string,
  paused: boolean,
  collectionSlug: string,
) {
  const result = await setDatasetSourcePausedCommand(await authzFromSession(), id, paused);
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/open-data");
  revalidatePath("/sources");
  revalidatePath(`/sources/dataset/${id}`);
  return result;
}

export async function setDatasetSourceCadenceAction(
  id: string,
  refreshIntervalMinutes: number,
  collectionSlug: string,
) {
  const result = await setDatasetSourceCadenceCommand(
    await authzFromSession(),
    id,
    DatasetCadenceUpdateSchema.parse({ refreshIntervalMinutes }),
  );
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/open-data");
  revalidatePath("/sources");
  revalidatePath(`/sources/dataset/${id}`);
  return result;
}

export async function setSourceAuthorityTierAction(
  id: string,
  authorityTier: string,
  collectionSlug: string,
) {
  const result = await setSourceAuthorityTierCommand(
    await authzFromSession(),
    SetSourceAuthorityTierSchema.parse({ id, authorityTier }),
  );
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/sources");
  return result;
}

export async function setSourceSensitivityAction(
  id: string,
  sensitivity: string,
  collectionSlug: string,
) {
  const result = await setSourceSensitivityCommand(
    await authzFromSession(),
    SetSourceSensitivitySchema.parse({ id, sensitivity }),
  );
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/sources");
  return result;
}

export async function deleteDatasetSourceAction(id: string, collectionSlug: string) {
  const result = await deleteDatasetSourceCommand(await authzFromSession(), id);
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/sources");
  revalidatePath("/open-data");
  revalidateServiceSurfaces();
  return result;
}

export async function installCatalogSourceAction(input: unknown) {
  const result = await installCatalogSourceCommand(
    await authzFromSession(),
    InstallCatalogSourceSchema.parse(input),
  );
  revalidatePath("/open-data");
  revalidatePath("/open-data/dataportal");
  revalidatePath("/sources");
  revalidatePath("/crawls");
  revalidatePath(`/collections/${result.collectionSlug}`);
  if (result.minted) revalidatePath("/collections");
  revalidateServiceSurfaces();
  return result;
}

/**
 * Option lists for the Kolada dataset dialog — live from Kolada's open API
 * (operator-time configuration browse, not a serving-path proxy). One action,
 * one roundtrip: the dialog needs both lists together.
 */
export async function koladaDatasetOptionsAction() {
  await requireCan("read", "Source");
  const { listKoladaKpiGroups, listKoladaMunicipalities } =
    await import("@/lib/source-catalog/providers/kolada");
  const [kpiGroups, municipalities] = await Promise.all([
    listKoladaKpiGroups(),
    listKoladaMunicipalities(),
  ]);
  return { kpiGroups, municipalities };
}

/**
 * Live table search for the SCB dataset dialog (search-as-you-type — the
 * table universe is far too large to preload).
 */
export async function scbTableSearchAction(query: unknown) {
  await requireCan("read", "Source");
  const q = z.string().trim().min(1).max(100).parse(query);
  const { searchScbTables } = await import("@/lib/source-catalog/providers/scb");
  return { tables: await searchScbTables(q) };
}

const FacetUris = z.array(z.string().url().max(500)).max(20);
const DataportalSearchInputSchema = z.object({
  q: z.string().trim().max(200).optional(),
  resourceTypes: z.array(z.enum(["dataset", "data_service", "dataset_series"])).optional(),
  publisherUris: FacetUris.optional(),
  publisherTypeUris: FacetUris.optional(),
  themeUris: FacetUris.optional(),
  formats: z.array(z.string().max(200)).max(20).optional(),
  licenseUris: FacetUris.optional(),
  accrualPeriodicityUris: FacetUris.optional(),
  hvdCategoryUris: FacetUris.optional(),
  accessRightsUris: FacetUris.optional(),
  nationalBasicData: z.boolean().optional(),
  conformsToSpec: z.boolean().optional(),
  apisOnly: z.boolean().optional(),
  seriesOnly: z.boolean().optional(),
  inSeriesUri: z.string().url().max(500).optional(),
  sort: z.enum(["relevance", "modified_desc", "modified_asc"]).default("relevance"),
  offset: z.number().int().min(0).max(10_000).default(0),
  limit: z.number().int().min(1).max(100).default(20),
});

/**
 * Live dataset search against Sveriges dataportal (EntryStore API) for the
 * /open-data/dataportal browser — operator-time configuration browse, not a
 * serving-path proxy (same class as the SCB/Kolada pickers).
 */
export async function dataportalSearchAction(input: unknown) {
  await requireCan("read", "Source");
  const parsed = DataportalSearchInputSchema.parse(input);
  const { searchDatasets } = await import("@/lib/dcat/registry/client");
  return searchDatasets({
    filters: {
      freeText: parsed.q,
      resourceTypes: parsed.resourceTypes,
      publisherUris: parsed.publisherUris,
      publisherTypeUris: parsed.publisherTypeUris,
      themeUris: parsed.themeUris,
      formats: parsed.formats,
      licenseUris: parsed.licenseUris,
      accrualPeriodicityUris: parsed.accrualPeriodicityUris,
      hvdCategoryUris: parsed.hvdCategoryUris,
      accessRightsUris: parsed.accessRightsUris,
      nationalBasicData: parsed.nationalBasicData,
      conformsToSpec: parsed.conformsToSpec,
      apisOnly: parsed.apisOnly,
      seriesOnly: parsed.seriesOnly,
      inSeriesUri: parsed.inSeriesUri,
    },
    sort: parsed.sort,
    offset: parsed.offset,
    limit: parsed.limit,
    withFacets: true,
  });
}

/**
 * Full details for one dataportal hit (the expand-row action): the search API
 * carries only the dataset's own properties, so distribution access/download
 * URLs need the entry's metadata export — one extra registry fetch.
 */
export async function dataportalDatasetDetailsAction(input: unknown) {
  await requireCan("read", "Source");
  const parsed = z
    .object({
      contextId: z.string().regex(/^\d+$/).max(20),
      entryId: z.string().regex(/^\d+$/).max(20),
    })
    .parse(input);
  const { dataportalBaseUrl, fetchDatasetDetails } = await import("@/lib/dcat/registry/client");
  const details = await fetchDatasetDetails(dataportalBaseUrl(), parsed.contextId, parsed.entryId);
  return details
    ? { metadata: details.metadata, properties: details.properties }
    : { metadata: null, properties: null };
}

/** Publisher display names for the dataportal browser's facet list. The cap
 * covers the full publisher facet (~360 orgs live) — kommuner resolve locally,
 * the rest are batched registry lookups cached across calls. */
export async function dataportalOrganisationNamesAction(uris: unknown) {
  await requireCan("read", "Source");
  const parsed = z.array(z.string().url().max(500)).max(500).parse(uris);
  const { dataportalBaseUrl, resolveOrganisationNames } =
    await import("@/lib/dcat/registry/client");
  return { names: await resolveOrganisationNames(dataportalBaseUrl(), parsed) };
}

/** Kommun option list for the SCB dataset dialog, from SCB's own codelist. */
export async function scbMunicipalitiesAction() {
  await requireCan("read", "Source");
  const { listScbMunicipalities } = await import("@/lib/source-catalog/providers/scb");
  return { municipalities: await listScbMunicipalities() };
}

/** Subject list for the Socialstyrelsen dataset dialog. */
export async function socialstyrelsenSubjectsAction() {
  await requireCan("read", "Source");
  const { listSdbSubjects } = await import("@/lib/source-catalog/providers/socialstyrelsen");
  return { subjects: await listSdbSubjects() };
}

/** Dimensions + value lists for one Socialstyrelsen subject (the filter pickers). */
export async function socialstyrelsenDimensionsAction(subject: unknown) {
  await requireCan("read", "Source");
  const safe = z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9_]+$/)
    .parse(subject);
  const { listSdbSubjectDimensions } =
    await import("@/lib/source-catalog/providers/socialstyrelsen");
  return { dimensions: await listSdbSubjectDimensions(safe) };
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

/**
 * Delete one indexed page from a crawl source (right-to-erasure path).
 * Excludes the URL from future crawls unless the operator unchecked it.
 */
export async function deleteCrawledPageAction(input: unknown) {
  const parsed = CrawlPageDeleteSchema.parse(input);
  const result = await deleteCrawledPageCommand(await authzFromSession(), parsed);
  revalidatePath(`/crawls/${parsed.sourceId}`);
  return result;
}

export async function deleteSourceStandaloneAction(sourceId: string) {
  const result = await deleteSourceStandaloneCommand(await authzFromSession(), sourceId);
  revalidatePath("/crawls");
  revalidateServiceSurfaces();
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
  revalidateServiceSurfaces();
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
  return previewCrawlSource(parsed, crawlerRuntime());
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

/** One flagged personal-data value shown in its surrounding context. */
export type PagePiiOccurrence = {
  kind: PiiKind;
  value: string;
  snippet: PiiSnippet;
  /** Nearest preceding markdown heading, when found. */
  sectionLabel: string | null;
};

export type PagePreviewContent = {
  rawText: string;
  /** Open ePlatform overview metadata when the page has it; null otherwise. */
  overview: OpenEplatformOverview | null;
  /** Flagged personal-data values highlighted in context (empty when clean). */
  piiOccurrences: PagePiiOccurrence[];
};

export async function getPageContentAction(
  sourceDocumentId: string,
): Promise<PagePreviewContent | null> {
  await requireCan("read", "Source");
  const [row] = await db
    .select({
      rawText: sourceDocument.rawText,
      metadata: sourceDocument.metadata,
      piiMatches: sourceDocument.piiMatches,
    })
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
  return {
    rawText: row.rawText,
    overview,
    piiOccurrences: buildPiiOccurrences(row.rawText, row.piiMatches),
  };
}

/**
 * Locate each flagged personal-data value in the page text and build a
 * highlighted-in-context snippet, mirroring the personuppgifter register so
 * the operator sees the same evidence from the page preview.
 */
function buildPiiOccurrences(text: string, matches: PiiMatches | null): PagePiiOccurrence[] {
  if (!matches) return [];
  const out: PagePiiOccurrence[] = [];
  for (const kind of PII_KINDS) {
    for (const value of matches[kind] ?? []) {
      const span = findFirstOccurrence(text, kind, value);
      if (!span) continue;
      out.push({
        kind,
        value,
        snippet: buildSnippet(text, span.index, span.length),
        sectionLabel: nearestSectionLabel(text, span.index),
      });
    }
  }
  return out;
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

/* -------------------------------------------------------------------------- */
/* Bulk actions                                                               */
/*                                                                            */
/* Each fans the page-scoped selection out over the matching single-item      */
/* command via `runBulk`, so every item keeps its own RBAC check + audit row  */
/* and partial failures surface as `{ succeeded, failed }`. The one upfront    */
/* `authz.require(...)` fails the whole batch fast for a fully denied caller.  */
/* -------------------------------------------------------------------------- */

export async function bulkDeleteSourcesAction(ids: string[]): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("update", "Source");
  const result = await runBulk(ids, (id) => deleteSourceStandaloneCommand(authz, id));
  revalidatePath("/crawls");
  revalidateServiceSurfaces();
  return result;
}

export async function bulkPauseSourcesAction(ids: string[]): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("update", "Source");
  const result = await runBulk(ids, (id) => pauseSourceCommand(authz, id));
  revalidatePath("/crawls");
  return result;
}

export async function bulkResumeSourcesAction(ids: string[]): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("update", "Source");
  const result = await runBulk(ids, (id) => resumeSourceCommand(authz, id));
  revalidatePath("/crawls");
  return result;
}

/**
 * Bulk re-run. Each source carries the collection to run it under (its first
 * linked collection, resolved client-side from the row). Paused / already-
 * running sources throw inside `triggerRunCommand` and land in `failed` — the
 * partial toast is the normal outcome for a mixed selection.
 */
export async function bulkTriggerRunSourcesAction(
  items: { sourceId: string; collectionSlug: string }[],
): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("update", "Source");
  const slugById = new Map(items.map((i) => [i.sourceId, i.collectionSlug]));
  const result = await runBulk(
    items.map((i) => i.sourceId),
    (id) => {
      const slug = slugById.get(id);
      if (!slug) throw new Error("Source is not linked to a knowledge space");
      return triggerRunCommand(authz, slug, id, { force: true });
    },
  );
  revalidatePath("/crawls");
  return result;
}

export async function bulkTagSourcesAction(
  ids: string[],
  tag: { key: string; label: string },
): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("update", "Source");
  const result = await runBulk(ids, (id) => setSourceTagsCommand(authz, id, [tag]));
  revalidatePath("/crawls");
  return result;
}

export async function bulkLinkSourcesToCollectionAction(
  ids: string[],
  collectionSlug: string,
): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("update", "Source");
  const result = await runBulk(ids, (id) =>
    linkSourceToCollectionsCommand(authz, id, [collectionSlug]),
  );
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/crawls");
  revalidateServiceSurfaces();
  return result;
}

/* Push sources (`/sources/push`) are homogeneous — each row is a data-source
   id — so delete, pause, and resume fan out directly. */

export async function bulkDeletePushSourcesAction(ids: string[]): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("update", "Source");
  const result = await runBulk(ids, (id) => deletePushSourceCommand(authz, id));
  revalidatePath("/sources/push");
  revalidatePath("/sources");
  revalidateServiceSurfaces();
  return result;
}

export async function bulkSetPushSourcesPausedAction(
  ids: string[],
  paused: boolean,
): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("update", "Source");
  const result = await runBulk(ids, (id) => setPushSourcePausedCommand(authz, id, paused));
  revalidatePath("/sources/push");
  return result;
}

/**
 * Bulk delete from the heterogeneous `/sources` overview. The row id is the
 * synthetic overview id; web rows delete their crawl source, push rows delete
 * the data source, and manual-upload rows have no standalone delete (they are
 * files inside a collection) so they fail with a clear message.
 */
export async function bulkDeleteSourceRowsAction(
  items: {
    id: string;
    kind: "web" | "manual_upload" | "push" | "dataset" | "curated";
    crawlSourceId: string | null;
  }[],
): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("update", "Source");
  const byId = new Map(items.map((i) => [i.id, i]));
  const result = await runBulk(
    items.map((i) => i.id),
    (id) => {
      const item = byId.get(id);
      if (!item) throw new Error("Unknown source");
      if (item.kind === "push") return deletePushSourceCommand(authz, id);
      if (item.kind === "curated") return deleteCuratedSourceCommand(authz, id);
      if (item.kind === "dataset") return deleteDatasetSourceCommand(authz, id);
      if (item.kind === "web" && item.crawlSourceId) {
        return deleteSourceStandaloneCommand(authz, item.crawlSourceId);
      }
      throw new Error("This source kind cannot be bulk-deleted here");
    },
  );
  revalidatePath("/sources");
  revalidatePath("/crawls");
  revalidatePath("/sources/push");
  revalidatePath("/sources/curated");
  return result;
}

/** Replace one crawl source's content tags (the per-resource "Add tags" editor). */
export async function setSourceContentTagsAction(
  sourceId: string,
  tags: { key: string; label: string }[],
): Promise<{ tagged: number }> {
  const result = await setSourceContentTagsCommand(await authzFromSession(), sourceId, tags);
  revalidatePath("/crawls");
  revalidatePath(`/crawls/${sourceId}`);
  revalidatePath("/sources");
  revalidatePath("/tags");
  return result;
}

/** Replace one data source's content tags (the per-resource "Add tags" editor). */
export async function setDataSourceContentTagsAction(
  dataSourceId: string,
  tags: { key: string; label: string }[],
): Promise<{ tagged: number }> {
  const result = await setDataSourceContentTagsCommand(
    await authzFromSession(),
    dataSourceId,
    tags,
  );
  revalidatePath("/sources");
  revalidatePath("/sources/curated");
  revalidatePath("/tags");
  return result;
}

/**
 * Tag selected /sources rows. Tags land on the canonical entity so /sources and
 * /crawls never diverge: web rows tag their backing crawl_source, every other
 * kind tags its own data_source.
 */
export async function bulkTagSourceRowsAction(
  items: {
    id: string;
    kind: "web" | "manual_upload" | "push" | "dataset" | "curated";
    crawlSourceId: string | null;
  }[],
  tag: { key: string; label: string },
): Promise<BulkResult> {
  const authz = await authzFromSession();
  authz.require("update", "Source");
  const byId = new Map(items.map((i) => [i.id, i]));
  const result = await runBulk(
    items.map((i) => i.id),
    (id) => {
      const item = byId.get(id);
      if (!item) throw new Error("Unknown source");
      if (item.kind === "web" && item.crawlSourceId) {
        return setSourceTagsCommand(authz, item.crawlSourceId, [tag]);
      }
      return setDataSourceTagsCommand(authz, id, [tag]);
    },
  );
  revalidatePath("/sources");
  revalidatePath("/crawls");
  revalidatePath("/sources/curated");
  revalidatePath("/tags");
  return result;
}

/* Curated knowledge spaces (OKF). The editor and tree call these; the source
   create/delete also flow through here. See docs/curated-knowledge.md. */

export async function createCuratedSourceAction(collectionSlug: string, input: unknown) {
  const source = await createCuratedSourceCommand(
    await authzFromSession(),
    collectionSlug,
    CuratedSourceCreateSchema.parse(input),
  );
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/sources");
  revalidateServiceSurfaces();
  return source;
}

/**
 * Cross-kind bulk re-index / delete from the collection's source catalog. The
 * selector is either the page-scoped explicit rows or the "all in space"
 * escalation (resolved server-side in the command). Revalidates the collection
 * page so the unified list reflects the new state.
 */
export async function bulkSourceCatalogAction(collectionSlug: string, input: unknown) {
  const { op, selector } = BulkSourceCatalogSchema.parse(input);
  const result = await bulkSourceCatalogCommand(await authzFromSession(), collectionSlug, {
    op,
    selector,
  });
  revalidatePath(`/collections/${collectionSlug}`);
  revalidatePath("/crawls");
  revalidatePath("/sources");
  revalidateServiceSurfaces();
  return result;
}

export async function listCuratedDocsAction(id: string) {
  return listCuratedDocsCommand(await authzFromSession(), id);
}

export async function getCuratedDocAction(id: string, conceptId: string) {
  return getCuratedDocCommand(await authzFromSession(), id, conceptId);
}

export async function upsertCuratedDocAction(id: string, input: unknown) {
  const result = await upsertCuratedDocCommand(
    await authzFromSession(),
    id,
    CuratedDocUpsertSchema.parse(input),
  );
  revalidatePath(`/sources/curated/${id}`);
  return result;
}

export async function deleteCuratedDocAction(id: string, input: unknown) {
  const result = await deleteCuratedDocCommand(
    await authzFromSession(),
    id,
    CuratedDocDeleteSchema.parse(input),
  );
  revalidatePath(`/sources/curated/${id}`);
  return result;
}

export async function renameCuratedDocAction(id: string, input: unknown) {
  const result = await renameCuratedDocCommand(
    await authzFromSession(),
    id,
    CuratedDocRenameSchema.parse(input),
  );
  revalidatePath(`/sources/curated/${id}`);
  return result;
}

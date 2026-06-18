/**
 * Orchestrator for one `crawl_run`. Called from:
 *  - The BullMQ worker (production).
 *  - The integration test (directly, with deps injected).
 *
 * Sequence:
 *   1. Mark the run `running`.
 *   2. Resolve the CrawlSource, its Collection, the Collection's pinned
 *      EmbeddingModel, and the EmbeddingModel's ProviderCredential.
 *   3. Run Crawlee (HTTP fetch).
 *   4. For each page: sha256 → chunk → embed → two-phase persist.
 *   5. Mark the run `completed` (or `failed` on uncaught exceptions).
 *
 * Failures inside per-page handling are logged + counted but don't fail the
 * whole run — partial coverage is more useful than zero coverage.
 */
import { createHash } from "node:crypto";
import { and, eq, inArray, sql } from "drizzle-orm";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import { db } from "@/lib/db/client";
import {
  chunk,
  collection,
  collectionSource,
  crawlRun,
  crawlRunPage,
  crawlSource,
  dataSource,
  embeddingModel,
  providerCredential,
  sourceDocument,
  sourceDocumentRelation,
  uploadedFile,
} from "@/lib/db/schema";
import { uuidArrayLiteral } from "@/lib/db/uuid-array";
import { decryptString } from "@/lib/crypto/encryption";
import { getTabularKind } from "@/lib/files/tabular";
import { deleteUploadedFile } from "@/lib/files/uploaded-files";
import { logger } from "@/lib/logger";
import {
  runCrawl,
  loadSitemap,
  isInSeedScope,
  runOpenEplatformAsStreaming,
  runFeedAsStreaming,
  isFeedMetadata,
  isNonHtmlUrl,
  isOpenEplatformMetadata,
  type CacheHint,
  type CrawlOutcome,
  type CrawlRunnerInput,
  type SitemapLoadResult,
  type FileLink,
  type DetectorMatch,
  type PageDateSources,
} from "@oddly-even/kravla";
import { crawlerKnobs, crawlerRuntime } from "@/lib/crawler-runtime";
import { guessMunicipalityName } from "@/lib/municipalities";
import { embedAndPersistPage } from "@/lib/indexer/embed-persist";
import { describeIndexingError } from "@/lib/indexer/error-message";
import { replaceSitemapUrls } from "@/lib/sources/sitemap-urls";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import { OrphanedJobError } from "@/lib/queue/orphaned-job";
import {
  deleteDcatEntity,
  markSourceDocumentSeenByUrl,
  pruneDcatDocumentsNotSeenInRun,
  pruneSourceDocumentsNotInSitemap,
  pruneSourceDocumentsNotSeenInRun,
  removeSourceDocumentByUrl,
} from "@/lib/indexer/source-documents";
import { runDcatCrawl, type DcatRunInfo } from "@/lib/dcat/consumer/run-dcat-crawl";
import { isDcatMetadata } from "@/lib/dcat/consumer/types";
import { embedderForModelRow } from "@/lib/providers/resilient-embedder";
import { recordAudit } from "@/lib/audit/recorder";
import { loadConfig } from "@/lib/config";
import { enqueueCrawlFileIngest, type CrawlFileJobData } from "@/lib/queue/file-ingest-queue";
import { isCancelRequested, clearCancelKey } from "@/lib/queue/cancel";
import { ensureWebDataSourceForCollection } from "@/lib/data-sources/data-sources";

/**
 * Optional dep injection for tests. In prod, all defaults are used.
 */
export type ProcessRunDeps = {
  /** Override the embedder. Defaults to `ai-sdk-factory` resolving the credential. */
  embeddingModelFactory?: (credentialId: string, modelName: string) => Promise<EmbeddingModelV3>;
  /** Override the crawler. Defaults to Crawlee CheerioCrawler. */
  runCrawl?: (input: CrawlRunnerInput) => Promise<CrawlOutcome>;
  /**
   * Skip conditional-GET cache hints (If-None-Match / If-Modified-Since)
   * and re-download every page. Used by manual "crawl now" with `force: true`
   * — usually for debugging stale CDN responses.
   */
  force?: boolean;
  attemptNumber?: number;
};

async function loadResumeSet(runId: string): Promise<{
  urls: Set<string>;
  counts: {
    indexed: number;
    unchanged: number;
    failed: number;
    indexingError: number;
    skippedRobots: number;
    skippedUnavailable: number;
  };
}> {
  const rows = await db
    .select({ url: crawlRunPage.url, status: crawlRunPage.status })
    .from(crawlRunPage)
    .where(eq(crawlRunPage.crawlRunId, runId));

  const urls = new Set<string>();
  const counts = {
    indexed: 0,
    unchanged: 0,
    failed: 0,
    indexingError: 0,
    skippedRobots: 0,
    skippedUnavailable: 0,
  };
  for (const r of rows) {
    urls.add(r.url);
    if (r.status === "indexed") counts.indexed++;
    else if (r.status === "unchanged") counts.unchanged++;
    else if (r.status === "indexing_error") counts.indexingError++;
    else if (r.status === "skipped_robots") counts.skippedRobots++;
    else if (r.status === "skipped_unavailable") counts.skippedUnavailable++;
    else counts.failed++;
  }
  return { urls, counts };
}

/**
 * Build the URL→cache-hint map for a source's existing pages. Only rows
 * that actually have an etag or last_modified are included — the crawler
 * checks for `undefined` (no hint → no conditional header).
 */
async function loadCacheHintsForSource(
  dataSourceIds: string[],
  urls?: string[],
): Promise<Map<string, CacheHint>> {
  const map = new Map<string, CacheHint>();
  if (dataSourceIds.length === 0 || (urls && urls.length === 0)) return map;

  const rows = await db
    .select({
      url: sourceDocument.externalId,
      etag: sourceDocument.etag,
      lastModified: sourceDocument.lastModified,
    })
    .from(sourceDocument)
    .where(
      and(
        inArray(sourceDocument.dataSourceId, dataSourceIds),
        ...(urls ? [inArray(sourceDocument.externalId, urls)] : []),
      ),
    );
  for (const r of rows) {
    if ((r.etag || r.lastModified) && !map.has(r.url)) {
      map.set(r.url, { etag: r.etag, lastModified: r.lastModified });
    }
  }
  return map;
}

async function loadPageFetchedAtForSource(
  dataSourceIds: string[],
  urls: string[],
): Promise<Map<string, Date>> {
  if (dataSourceIds.length === 0 || urls.length === 0) return new Map();
  const rows = await db
    .select({ url: sourceDocument.externalId, fetchedAt: sourceDocument.fetchedAt })
    .from(sourceDocument)
    .where(
      and(
        inArray(sourceDocument.dataSourceId, dataSourceIds),
        inArray(sourceDocument.externalId, urls),
      ),
    );
  const map = new Map<string, Date>();
  for (const r of rows) {
    if (r.fetchedAt && !map.has(r.url)) map.set(r.url, r.fetchedAt);
  }
  return map;
}

async function hasSourceDocumentCoverageForUrls(
  dataSourceIds: string[],
  urls: string[],
): Promise<boolean> {
  if (dataSourceIds.length === 0 || urls.length === 0) return false;

  const [row] = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(sourceDocument)
    .where(
      and(
        inArray(sourceDocument.dataSourceId, dataSourceIds),
        inArray(sourceDocument.externalId, urls),
        inArray(sourceDocument.kind, ["web_page", "e_service"]),
      ),
    );

  return Number(row?.count ?? 0) >= dataSourceIds.length * urls.length;
}

/**
 * Bump a source's `next_refresh_at` to
 * `NOW() + refresh_interval_minutes + jitter(0, 30min)`.
 * Called on every terminal `crawl_run` outcome (success OR exhausted
 * failure) so a permanently broken source can't be re-enqueued by every
 * sweep tick.
 */
async function bumpNextRefreshAt(
  crawlSourceId: string,
  refreshIntervalMinutes: number,
  autoRefresh: boolean,
): Promise<void> {
  // Manual sources are never swept, so their nextRefreshAt is meaningless —
  // leave it untouched rather than pushing it forward on each on-demand run.
  if (!autoRefresh) return;
  await db
    .update(crawlSource)
    .set({
      nextRefreshAt: sql`NOW() + (${refreshIntervalMinutes} * interval '1 minute') + (random() * interval '30 minutes')`,
    })
    .where(eq(crawlSource.id, crawlSourceId));
}

type ExistingPageState = {
  id: string;
  contentHash: Buffer;
  title: string | null;
  rawText: string;
  metadata: Record<string, unknown> | null;
  etag: string | null;
  lastModified: string | null;
  publishedAt: Date | null;
  modifiedAt: Date | null;
  dateSources: PageDateSources | null;
};

async function loadExistingPageState(
  dataSourceId: string,
  url: string,
): Promise<ExistingPageState | null> {
  const [row] = await db
    .select({
      id: sourceDocument.id,
      contentHash: sourceDocument.contentHash,
      title: sourceDocument.title,
      rawText: sourceDocument.rawText,
      metadata: sourceDocument.metadata,
      etag: sourceDocument.etag,
      lastModified: sourceDocument.lastModified,
      publishedAt: sourceDocument.publishedAt,
      modifiedAt: sourceDocument.modifiedAt,
      dateSources: sourceDocument.dateSources,
    })
    .from(sourceDocument)
    .where(and(eq(sourceDocument.dataSourceId, dataSourceId), eq(sourceDocument.externalId, url)))
    .limit(1);
  return row ?? null;
}

async function sourceDocumentHasChunksForModel(
  dataSourceId: string,
  externalId: string,
  embeddingModelId: string,
): Promise<boolean> {
  const [row] = await db
    .select({ id: chunk.id })
    .from(chunk)
    .innerJoin(sourceDocument, eq(sourceDocument.id, chunk.sourceDocumentId))
    .where(
      and(
        eq(sourceDocument.dataSourceId, dataSourceId),
        eq(sourceDocument.externalId, externalId),
        eq(chunk.embeddingModelId, embeddingModelId),
      ),
    )
    .limit(1);
  return row !== undefined;
}

async function modelsWithChunksForSourceDocument(
  dataSourceId: string,
  externalId: string,
  modelIds: string[],
): Promise<Set<string>> {
  if (modelIds.length === 0) return new Set();
  const rows = await db
    .select({ modelId: chunk.embeddingModelId })
    .from(chunk)
    .innerJoin(sourceDocument, eq(sourceDocument.id, chunk.sourceDocumentId))
    .where(
      and(
        eq(sourceDocument.dataSourceId, dataSourceId),
        eq(sourceDocument.externalId, externalId),
        inArray(chunk.embeddingModelId, modelIds),
      ),
    )
    .groupBy(chunk.embeddingModelId);
  return new Set(rows.map((r) => r.modelId));
}

function buildIndexContentHashInput(
  rawText: string,
  metadata: Record<string, unknown> | null | undefined,
  extraChunks: string[] | undefined,
): string {
  const parts = [rawText];
  if (extraChunks && extraChunks.length > 0) {
    parts.push("---extra-chunks---", ...extraChunks);
  }
  if (isOpenEplatformMetadata(metadata) || isFeedMetadata(metadata)) {
    parts.push("---metadata---", JSON.stringify(metadata));
  }
  // Harvested DCAT datasets: the canonical entity hash stands in for the
  // whole metadata blob (entityNt carries parser-run-dependent blank-node
  // labels, so hashing it verbatim would cause spurious re-indexing).
  if (isDcatMetadata(metadata)) {
    parts.push("---dcat-entity---", metadata.entityHash);
  }
  return parts.join("\n");
}

/**
 * Build the `sitemap_state` jsonb payload to persist on `crawl_source`.
 * Caller hands us the loader result + the previous state (so first-seen
 * timestamps could be preserved, though we don't currently track those
 * per-sub-sitemap). When `errors` is non-empty AND `entries` is empty,
 * the load wholly failed and we surface the first error as `lastError`
 * for the source-detail UI. When some sub-sitemaps loaded and some
 * didn't, both data and errors land in the state.
 */
function buildSitemapState(result: SitemapLoadResult): {
  hash: string;
  urlCount: number;
  subStates: Record<string, { lastmod: string | null; urlCount: number; hash: string }>;
  lastError: { at: string; location: string; message: string } | null;
  lastSuccessAt: string | null;
  disposition?: { html: number; outOfScope: number; nonHtmlByExt: Record<string, number> };
} {
  const nowIso = new Date().toISOString();
  const firstError = result.errors[0] ?? null;
  return {
    hash: result.hash,
    urlCount: result.entries.length,
    subStates: result.subStates,
    lastError: firstError,
    lastSuccessAt: result.entries.length > 0 ? nowIso : null,
  };
}

function isRemovableHttpFailure(status?: number): boolean {
  return status === 404 || status === 410;
}

/**
 * Tally every sitemap entry into one of: in-scope HTML (enqueued),
 * out-of-scope (failed `isInSeedScope`), or non-HTML grouped by file
 * extension. Used to render the operator-facing "why aren't all URLs
 * indexed?" breakdown on the source detail page. Counts are mutually
 * exclusive — scope check first, then non-HTML.
 */
function computeSitemapDisposition(
  entries: { url: string }[],
  seedUrl: string,
): { html: number; outOfScope: number; nonHtmlByExt: Record<string, number> } {
  let html = 0;
  let outOfScope = 0;
  const nonHtmlByExt: Record<string, number> = {};
  for (const e of entries) {
    if (!isInSeedScope(seedUrl, e.url)) {
      outOfScope += 1;
      continue;
    }
    if (isNonHtmlUrl(e.url)) {
      let ext: string;
      try {
        ext = new URL(e.url).pathname.toLowerCase().match(/\.[a-z0-9]+$/)?.[0] ?? "(unknown)";
      } catch {
        ext = "(unknown)";
      }
      nonHtmlByExt[ext] = (nonHtmlByExt[ext] ?? 0) + 1;
      continue;
    }
    html += 1;
  }
  return { html, outOfScope, nonHtmlByExt };
}

async function markKnownUrlsUnchanged(
  dataSourceIds: string[],
  crawlRunId: string,
  urls: string[],
  lastmodByUrl?: Map<string, string>,
): Promise<number> {
  if (dataSourceIds.length === 0 || urls.length === 0) return 0;
  const rows = await db
    .update(sourceDocument)
    .set({
      lastSeenAt: new Date(),
      lastSeenCrawlRunId: crawlRunId,
      updatedAt: new Date(),
    })
    .where(
      and(
        inArray(sourceDocument.dataSourceId, dataSourceIds),
        inArray(sourceDocument.externalId, urls),
      ),
    )
    .returning({ id: sourceDocument.id, url: sourceDocument.externalId });
  if (rows.length === 0) return 0;

  // Skipped pages never reach the runner, so kravla's date resolution never
  // runs for them — without this, documents crawled before the date columns
  // existed (or whose site only exposes dates via the sitemap) would keep a
  // NULL modified_at forever. The sitemap <lastmod> is already in hand;
  // backfill it where no better signal was ever resolved (modified_at IS
  // NULL), and let effective_date follow the modified-then-published cascade.
  const backfill = urls
    .map((url) => ({ url, lastmod: lastmodByUrl?.get(url) }))
    .filter((e): e is { url: string; lastmod: string } => e.lastmod != null);
  if (backfill.length > 0) {
    await db.execute(sql`
      UPDATE source_document sd
      SET modified_at = v.lastmod,
          effective_date = v.lastmod,
          date_sources = coalesce(sd.date_sources, '{}'::jsonb)
            || '{"modifiedAt":"sitemap-lastmod"}'::jsonb
      FROM jsonb_to_recordset(${JSON.stringify(backfill)}::jsonb)
        AS v(url text, lastmod timestamptz)
      WHERE sd.data_source_id = ANY(${sql.raw(uuidArrayLiteral(dataSourceIds))})
        AND sd.external_id = v.url
        AND sd.modified_at IS NULL
    `);
  }

  const now = new Date();
  const uniqueByUrl = new Map<string, string>();
  for (const row of rows) if (!uniqueByUrl.has(row.url)) uniqueByUrl.set(row.url, row.id);

  const batchSize = 500;
  const uniqueRows = [...uniqueByUrl.entries()];
  for (let i = 0; i < uniqueRows.length; i += batchSize) {
    const batch = uniqueRows.slice(i, i + batchSize);
    await db
      .insert(crawlRunPage)
      .values(
        batch.map(([url, id]) => ({
          crawlRunId,
          url,
          status: "unchanged" as const,
          sourceDocumentId: id,
          recordedAt: now,
        })),
      )
      .onConflictDoNothing({
        target: [crawlRunPage.crawlRunId, crawlRunPage.url],
      });
  }

  return uniqueRows.length;
}

export async function processCrawlRun(runId: string, deps: ProcessRunDeps = {}): Promise<void> {
  const log = logger.child({ runId });

  // ---- 1. Load context ----------------------------------------------------
  const [runRow] = await db.select().from(crawlRun).where(eq(crawlRun.id, runId)).limit(1);
  if (!runRow) throw new OrphanedJobError(`crawl_run ${runId} not found`);
  if (runRow.status === "cancelled") {
    log.info("crawl run already cancelled; skipping");
    return;
  }

  const [sourceRow] = await db
    .select()
    .from(crawlSource)
    .where(eq(crawlSource.id, runRow.crawlSourceId))
    .limit(1);
  if (!sourceRow) {
    throw new OrphanedJobError(
      `crawl_source ${runRow.crawlSourceId} not found (orphaned crawl_run ${runId})`,
    );
  }

  // Load ALL (model, collection) pairs — a source may be linked to
  // multiple collections with different embedding models. The crawl is
  // source-level; embedding is per-model.
  const linkRows = await db
    .select({
      model: embeddingModel,
      collectionId: collection.id,
      providerKind: providerCredential.kind,
      // Sub-scope boundary: NULL = whole-site link; non-null = only ingest
      // pages whose URL is under this prefix into the collection.
      pathPrefix: collectionSource.pathPrefix,
    })
    .from(collectionSource)
    .innerJoin(collection, eq(collection.id, collectionSource.collectionId))
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .innerJoin(providerCredential, eq(providerCredential.id, embeddingModel.providerCredentialId))
    .where(eq(collectionSource.crawlSourceId, sourceRow.id));
  if (linkRows.length === 0) {
    throw new Error(
      `crawl_source ${sourceRow.id} is not linked to any Collection — register it via POST /api/collections/{slug}/sources instead of inserting directly`,
    );
  }

  const sourceTargets = await Promise.all(
    linkRows.map(async (row) => ({
      ...row,
      dataSource: await ensureWebDataSourceForCollection({
        collectionId: row.collectionId,
        crawlSourceId: sourceRow.id,
        name: sourceRow.url,
      }),
    })),
  );

  const run = runRow;
  const source = sourceRow;

  // ---- 1b. Resume detection -----------------------------------------------
  const resume = await loadResumeSet(run.id);
  const isResume = resume.urls.size > 0;
  if (isResume) {
    log.info(
      { attempt: deps.attemptNumber, resumeSetSize: resume.urls.size, ...resume.counts },
      "resuming from previous attempt",
    );
  }

  // ---- 2. Mark running ---------------------------------------------------
  const startedAt = Date.now();
  const [startedRun] = await db
    .update(crawlRun)
    .set({ status: "running", ...(isResume ? {} : { startedAt: new Date() }) })
    .where(and(eq(crawlRun.id, run.id), inArray(crawlRun.status, ["queued", "running"])))
    .returning({ id: crawlRun.id });
  if (!startedRun) {
    const [latestRunState] = await db
      .select({ status: crawlRun.status })
      .from(crawlRun)
      .where(eq(crawlRun.id, run.id))
      .limit(1);
    if (latestRunState?.status === "cancelled") {
      log.info("crawl run already cancelled; skipping");
      return;
    }
    if (latestRunState?.status === "completed" || latestRunState?.status === "failed") {
      log.info({ status: latestRunState.status }, "crawl run already terminal; skipping stale job");
      return;
    }
    throw new Error(`crawl_run ${run.id} is not queued or running`);
  }

  await recordAudit({
    action: "crawl.run.start",
    actorKind: "worker",
    actorRef: "crawl-worker",
    targetType: "crawl_run",
    targetId: run.id,
    params: {
      crawlSourceId: source.id,
      seedUrl: source.url,
      crawlType: source.crawlType,
      depth: source.depth,
      modelCount: sourceTargets.length,
    },
    result: "ok",
  });

  // ---- Cancel support ---------------------------------------------------
  const abortController = new AbortController();
  if (await isCancelRequested(runId)) {
    log.info("crawl run cancel observed before start");
    abortController.abort(new Error("crawl run cancel requested"));
  }
  const cancelPoll = setInterval(async () => {
    try {
      if (abortController.signal.aborted) {
        clearInterval(cancelPoll);
        return;
      }
      if (await isCancelRequested(runId)) {
        log.info("crawl run cancel observed; aborting");
        abortController.abort(new Error("crawl run cancel requested"));
        clearInterval(cancelPoll);
      }
    } catch (err) {
      log.error({ err }, "crawl run cancel poll failed");
    }
  }, 5_000);

  let newSitemapState: ReturnType<typeof buildSitemapState> | undefined;
  /** Set when the sitemap loaded with the exact same hash as last run — we
   * still persist `lastSuccessAt` so the UI shows "checked X ago", but we
   * skip every page-level write since nothing changed. */
  let sitemapUnchangedShortCircuit = false;

  try {
    // ---- 3. Resolve embedding models for all linked collections ---------
    type ResolvedModel = {
      model: (typeof linkRows)[0]["model"];
      collectionId: string;
      dataSourceId: string;
      providerKind: (typeof linkRows)[0]["providerKind"];
      embedder: EmbeddingModelV3;
      /** Sub-scope prefix, or null for a whole-site link. */
      pathPrefix: string | null;
    };
    const resolvedModels: ResolvedModel[] = [];
    for (const target of sourceTargets) {
      const embedder: EmbeddingModelV3 = deps.embeddingModelFactory
        ? await deps.embeddingModelFactory(
            target.model.providerCredentialId,
            target.model.modelName,
          )
        : await embedderForModelRow(target.model);
      resolvedModels.push({
        model: target.model,
        collectionId: target.collectionId,
        dataSourceId: target.dataSource.id,
        providerKind: target.providerKind as ResolvedModel["providerKind"],
        embedder,
        pathPrefix: target.pathPrefix,
      });
    }

    // Targets whose data_source was deleted mid-run (operator unlinked the
    // source from a collection while the crawl was running). The target list
    // above is frozen at run start, so without this every subsequent page
    // would fail its insert with an FK violation — and, because targets
    // sharing a model are processed serially, poison the surviving targets'
    // writes too. A dead target is dropped for the rest of the run; the
    // unlink path already cleans up its documents and derived tables.
    const deadDataSourceIds = new Set<string>();
    async function isDeadTargetError(rm: ResolvedModel, err: unknown): Promise<boolean> {
      if (!isForeignKeyViolation(err)) return false;
      const [row] = await db
        .select({ id: dataSource.id })
        .from(dataSource)
        .where(eq(dataSource.id, rm.dataSourceId))
        .limit(1);
      return !row;
    }
    function markTargetDead(rm: ResolvedModel): void {
      deadDataSourceIds.add(rm.dataSourceId);
      log.warn(
        { dataSourceId: rm.dataSourceId, collectionId: rm.collectionId },
        "target data_source deleted mid-run (source unlinked from collection); dropping target",
      );
      if (resolvedModels.every((m) => deadDataSourceIds.has(m.dataSourceId))) {
        abortController.abort(new Error("every collection link was removed mid-run"));
      }
    }

    // ---- 4. Crawl + index (streaming) --------------------------------------
    // Pages are embedded and persisted as they arrive from the crawler, so
    // the UI reflects progress in near-real-time instead of waiting for the
    // full crawl to finish.
    const httpAuth = await resolveHttpAuth(source);
    const config = loadConfig();

    // ---- 4a. Sitemap discovery + filtering --------------------------------
    // Sitemap-mode only. Load the sitemap, persist health snapshot
    // (used by the source-detail UI), and either short-circuit the run
    // when the whole-index hash matches the stored one OR feed the
    // per-URL lastmod filter. Crawl-mode sources don't probe the
    // sitemap — that augmentation was considered but rejected because
    // (a) the fixture server always serves /sitemap.xml so every
    // existing integration test would gain extra seed URLs, and
    // (b) we don't have an explicit opt-in flag to gate it. Revisit
    // when there's a per-source toggle.
    let sitemapUrls: string[] | undefined;
    let sitemapAllUrls: string[] | undefined;
    let sitemapSkippedUrls: string[] = [];
    // Per-URL <lastmod> (ISO), handed to the runner so it can feed each
    // page's normalized `modified_at` (lowest-priority signal in the cascade).
    let sitemapLastmodByUrl: Map<string, string> | undefined;

    if (source.crawlType === "sitemap" && !deps.force) {
      const result = await loadSitemap(source.url, crawlerRuntime());
      newSitemapState = buildSitemapState(result);

      if (result.errors.length > 0) {
        log.warn(
          {
            errorCount: result.errors.length,
            entriesLoaded: result.entries.length,
            firstError: result.errors[0],
            discoveredLocations: result.discoveredLocations,
          },
          "sitemap load reported errors",
        );
      }

      // No entries AND errors → can't crawl. Surface explicitly rather
      // than fall through to an empty run that looks successful.
      if (result.entries.length === 0 && result.errors.length > 0) {
        throw new Error(
          `sitemap load failed: ${result.errors[0]?.message ?? "unknown error"} (at ${result.errors[0]?.location ?? "?"})`,
        );
      }

      const scopedEntries = result.entries.filter(
        (e) => isInSeedScope(source.url, e.url) && !isNonHtmlUrl(e.url),
      );
      sitemapAllUrls = scopedEntries.map((e) => e.url);
      sitemapLastmodByUrl = new Map(
        scopedEntries.filter((e) => e.lastmod).map((e) => [e.url, e.lastmod!.toISOString()]),
      );

      // Persist the in-scope URL set (even when the run short-circuits below)
      // so sub-scope coverage counts stay an instant DB lookup.
      await replaceSitemapUrls(source.id, sitemapAllUrls);

      newSitemapState.disposition = computeSitemapDisposition(result.entries, source.url);

      // Whole-index hash short-circuit. Requires:
      //   - clean load (no errors),
      //   - non-empty entries (don't short-circuit a source that has
      //     degraded to zero URLs — worth re-running to verify),
      //   - hash equality with the stored state,
      //   - EVERY entry carries a `lastmod`. Without lastmod the
      //     sitemap can't prove URL content hasn't changed — only that
      //     the URL set hasn't. Falling through to the per-URL filter
      //     (which conservatively re-fetches URLs without lastmod) is
      //     the safe path; otherwise content edits on a stable URL
      //     would never re-index. Test:
      //     "does not trust URL-only unchanged sitemaps as freshness proof".
      const prevState = source.sitemapState;
      const everyEntryHasLastmod = scopedEntries.every((e) => e.lastmod != null);
      const hasDocumentCoverage = await hasSourceDocumentCoverageForUrls(
        sourceTargets.map((target) => target.dataSource.id),
        sitemapAllUrls,
      );
      if (
        prevState &&
        prevState.hash === result.hash &&
        result.entries.length > 0 &&
        result.errors.length === 0 &&
        everyEntryHasLastmod &&
        hasDocumentCoverage
      ) {
        sitemapUnchangedShortCircuit = true;
        log.info(
          { urlCount: result.entries.length, hash: result.hash },
          "sitemap hash unchanged — short-circuiting run",
        );
        // Skip per-URL filter and don't enqueue any URLs. The run ends
        // in the normal "completed" branch with pagesCount=0.
        sitemapUrls = [];
        sitemapSkippedUrls = sitemapAllUrls;
      } else if (prevState) {
        // Refresh run (existing source) — filter by per-URL lastmod.
        const pageFetchedAt = await loadPageFetchedAtForSource(
          sourceTargets.map((target) => target.dataSource.id),
          sitemapAllUrls,
        );
        const filteredUrls = scopedEntries
          .filter((e) => {
            if (!e.lastmod) return true;
            const fetched = pageFetchedAt.get(e.url);
            if (!fetched) return true;
            return e.lastmod > fetched;
          })
          .map((e) => e.url);

        sitemapSkippedUrls = scopedEntries
          .filter(
            (e) => e.lastmod && pageFetchedAt.get(e.url) && e.lastmod <= pageFetchedAt.get(e.url)!,
          )
          .map((e) => e.url);

        const noLastmod = scopedEntries.filter((e) => !e.lastmod);
        const newUrls = scopedEntries.filter((e) => !pageFetchedAt.has(e.url));
        const changedByLastmod = scopedEntries.filter(
          (e) => e.lastmod && pageFetchedAt.has(e.url) && e.lastmod > pageFetchedAt.get(e.url)!,
        );

        log.info(
          {
            total: sitemapAllUrls.length,
            skippedByLastmod: sitemapAllUrls.length - filteredUrls.length,
            toFetch: filteredUrls.length,
            noLastmod: noLastmod.length,
            newUrls: newUrls.length,
            changedByLastmod: changedByLastmod.length,
          },
          "sitemap lastmod filter breakdown",
        );
        sitemapUrls = filteredUrls;
      } else {
        // First crawl — fetch everything.
        sitemapUrls = scopedEntries.map((e) => e.url);
      }

      // Persist the new sitemap state immediately (independent of the run
      // outcome) so a long-running crawl that crashes still leaves the
      // operator with up-to-date sitemap diagnostics.
      await db
        .update(crawlSource)
        .set({ sitemapState: newSitemapState })
        .where(eq(crawlSource.id, source.id));
    }

    const cacheHints = deps.force
      ? undefined
      : await loadCacheHintsForSource(
          sourceTargets.map((target) => target.dataSource.id),
          sitemapUrls ?? sitemapAllUrls,
        );
    const isFirstCrawl = !cacheHints || cacheHints.size === 0;

    let indexedCount = resume.counts.indexed;
    let unchangedCount = resume.counts.unchanged;
    let indexingErrorCount = resume.counts.indexingError;
    let failedCount = resume.counts.failed;
    let nonRemovableFailedCount = resume.counts.failed;
    let skippedUnavailableCount = resume.counts.skippedUnavailable;
    let processedCount = resume.urls.size;
    const discoveredFiles = new Map<string, DiscoveredFile>();
    const touchedHtmlUrls = new Set<string>();

    async function embedPageForModel(
      url: string,
      title: string | null,
      rawText: string,
      contentHash: Buffer,
      etag: string | null,
      lastModified: string | null,
      publishedAt: string | null,
      modifiedAt: string | null,
      dateSources: PageDateSources | null,
      rm: ResolvedModel,
      force: boolean,
      // Specialised-crawler hooks. `metadata` is the structured per-page
      // record (e.g. Open ePlatform's category / requires_login fields);
      // persisted alongside `rawText` so projection tools like
      // `search_eservices` can re-shape hits without re-fetching the
      // portal. `extraChunks` are short per-field views (name+category,
      // name alone) the indexer should embed alongside `rawText` for
      // better recall on short queries.
      metadata?: Record<string, unknown> | null,
      detectedPlatforms?: DetectorMatch[],
      extraChunks?: string[],
    ): Promise<{
      contentChanged: boolean;
      isNew: boolean;
      sourceDocumentId: string;
      chunksWritten: number;
    }> {
      return embedAndPersistPage({
        page: {
          url,
          title,
          rawText,
          contentHash,
          etag,
          lastModified,
          publishedAt,
          modifiedAt,
          dateSources,
          metadata: metadata ?? null,
          detectedPlatforms: detectedPlatforms ?? [],
        },
        extraChunks,
        target: {
          collectionId: rm.collectionId,
          dataSourceId: rm.dataSourceId,
          model: rm.model,
          providerKind: rm.providerKind,
          embedder: rm.embedder,
        },
        phase: "crawl-embed",
        crawlRunId: run.id,
        abortSignal: abortController.signal,
        force,
      });
    }

    async function updateRunProgress() {
      await db.update(crawlRun).set({ pagesCount: indexedCount }).where(eq(crawlRun.id, run.id));
    }

    const dataSourceIds = sourceTargets.map((target) => target.dataSource.id);

    if (!isResume && sitemapSkippedUrls.length > 0) {
      const skippedCount = await markKnownUrlsUnchanged(
        dataSourceIds,
        run.id,
        sitemapSkippedUrls,
        sitemapLastmodByUrl,
      );
      unchangedCount += skippedCount;
      processedCount += skippedCount;
      await updateRunProgress();
    }

    const totalToCrawl = sitemapUrls?.length ?? sitemapAllUrls?.length ?? null;
    if (totalToCrawl != null) {
      await db
        .update(crawlRun)
        .set({ pagesToCrawl: totalToCrawl + sitemapSkippedUrls.length })
        .where(eq(crawlRun.id, run.id));
    }

    // Open ePlatform and feed sources go through their streaming adapters;
    // dcat sources take the Ladan-local DCAT/LDES runner (kravla owns crawl
    // mechanics, but DCAT is metadata harvesting, not crawling); everything
    // else uses the generic Crawlee runner (or the test-injected override).
    let dcatRunInfo: DcatRunInfo | null = null;
    const dcatCrawler = async (input: CrawlRunnerInput): Promise<CrawlOutcome> => {
      const outcome = await runDcatCrawl({
        ...input,
        dcatState: source.dcatState,
        bearerToken: source.httpAuthBearerEncrypted
          ? decryptString(source.httpAuthBearerEncrypted)
          : null,
        onDelete: (entityIri) => deleteDcatEntity(dataSourceIds, entityIri),
        onDcatState: async (state) => {
          await db
            .update(crawlSource)
            .set({ dcatState: state })
            .where(eq(crawlSource.id, source.id));
        },
      });
      dcatRunInfo = outcome.dcat;
      return outcome;
    };
    const crawler =
      source.crawlType === "open_eplatform"
        ? runOpenEplatformAsStreaming
        : source.crawlType === "feed"
          ? (deps.runCrawl ?? runFeedAsStreaming)
          : source.crawlType === "dcat"
            ? dcatCrawler
            : (deps.runCrawl ?? runCrawl);
    let robotsSnapshotPersisted = false;
    async function persistRobotsSnapshot(snapshot: NonNullable<CrawlOutcome["robots"]>) {
      await db
        .update(crawlSource)
        .set({ robotsState: snapshot })
        .where(eq(crawlSource.id, source.id));
      robotsSnapshotPersisted = true;
    }

    const outcome = await crawler({
      ...crawlerRuntime(),
      ...crawlerKnobs(),
      // Display name for harvested e-services (open_eplatform only) — kravla
      // ships no municipality registry, so the caller derives it.
      municipalityName:
        source.crawlType === "open_eplatform" ? guessMunicipalityName(source.url) : undefined,
      seedUrl: source.url,
      // kravla's input union doesn't know "dcat"; the dcat branch dispatches
      // to the Ladan-local runner, which ignores this field entirely.
      crawlType: source.crawlType === "dcat" ? "feed" : source.crawlType,
      depth: source.depth,
      crawlScope: source.crawlScope,
      excludeUrlPatterns: source.excludeUrlPatterns,
      indexLinkedFiles: source.indexLinkedFiles,
      // Always discover tabular links (csv/xlsx) so the run can either ingest
      // them (index_linked_datasets) or count them as skipped — the operator
      // nudge toward the toggle.
      includeTabularFileLinks: true,
      httpAuth,
      cacheHints,
      sitemapUrls: sitemapUrls?.map((url) => ({
        url,
        lastmod: sitemapLastmodByUrl?.get(url) ?? null,
      })),
      skipUrls: isResume ? resume.urls : undefined,
      maxRequestsPerMinute:
        source.maxRequestsPerMinute ??
        (isFirstCrawl ? config.CRAWL_RATE_INITIAL : config.CRAWL_RATE_REFRESH),
      requestDelaySeconds: source.requestDelaySeconds ?? undefined,
      signal: abortController.signal,
      onRobotsLoaded: persistRobotsSnapshot,

      async onPage(p) {
        if (abortController.signal.aborted) return;
        const pageStartedAt = Date.now();
        let pageStatus: "indexed" | "unchanged" | "indexing_error" = "unchanged";
        log.info({ url: p.url }, "processing page");
        try {
          touchedHtmlUrls.add(p.url);
          // PII masking happens inside `embedAndPersistPage` (raw text is
          // persisted unmodified, chunks derive from the masked variant), so
          // the hash below tracks the SOURCE — a PII_MASK_KINDS change never
          // masquerades as a content change.
          // Hash the text that affects embedding output. Generic metadata is
          // persisted for display/filtering, but metadata-only enrichments
          // must not make legacy pages look content-changed after deploy.
          const hashInput = buildIndexContentHashInput(p.rawText, p.metadata, p.extraChunks);
          const contentHash = createHash("sha256").update(hashInput).digest();
          let anyChanged = false;
          let isNewPage = true;
          let sourceDocumentId: string | null = null;
          // Per-(collection, model) outcome — collected per target, folded in
          // the original resolvedModels order below so the accumulator
          // semantics match the old serial loop exactly.
          type ModelOutcome = {
            existingPageId: string | null;
            changed: boolean;
            resultIsNew: boolean;
            resultSourceDocumentId: string | null;
          };
          const processModel = async (
            rm: (typeof resolvedModels)[number],
          ): Promise<ModelOutcome | null> => {
            // Sub-scope link: only ingest pages under its prefix into that
            // collection. Out-of-prefix pages still flow to whole-site links.
            if (rm.pathPrefix && !isInSeedScope(rm.pathPrefix, p.url)) return null;
            const existingPage = await loadExistingPageState(rm.dataSourceId, p.url);
            const pageContentChanged =
              deps.force ||
              !existingPage ||
              !existingPage.contentHash.equals(contentHash) ||
              existingPage.title !== p.title;
            if (
              !pageContentChanged &&
              (await sourceDocumentHasChunksForModel(rm.dataSourceId, p.url, rm.model.id))
            ) {
              const metadata = {
                ...(p.metadata ?? {}),
                ...(p.detectedPlatforms && p.detectedPlatforms.length > 0
                  ? {
                      detectedPlatforms: p.detectedPlatforms.map((match) => ({
                        detectorId: match.detectorId,
                        confidence: match.confidence,
                        evidence: match.evidence,
                        ...(match.metadata ? { metadata: match.metadata } : {}),
                      })),
                    }
                  : {}),
              };
              // Content is unchanged, so only refresh effective_date when the
              // page carries an explicit content date — never fall back to the
              // fetch time here, or an unmodified page would look freshly
              // dated after every refresh sweep.
              const refreshedContentDate = p.modifiedAt ?? p.publishedAt;
              await db
                .update(sourceDocument)
                .set({
                  fetchedAt: new Date(),
                  etag: p.etag,
                  lastModified: p.lastModified,
                  publishedAt: p.publishedAt ? new Date(p.publishedAt) : null,
                  modifiedAt: p.modifiedAt ? new Date(p.modifiedAt) : null,
                  dateSources: p.dateSources,
                  metadata,
                  lastSeenAt: new Date(),
                  lastSeenCrawlRunId: run.id,
                  updatedAt: new Date(),
                  ...(refreshedContentDate
                    ? { effectiveDate: new Date(refreshedContentDate) }
                    : {}),
                })
                .where(eq(sourceDocument.id, existingPage!.id));
              return {
                existingPageId: existingPage!.id,
                changed: false,
                resultIsNew: false,
                resultSourceDocumentId: null,
              };
            }
            const result = await embedPageForModel(
              p.url,
              p.title,
              p.rawText,
              contentHash,
              p.etag,
              p.lastModified,
              p.publishedAt,
              p.modifiedAt,
              p.dateSources,
              rm,
              Boolean(pageContentChanged),
              p.metadata,
              p.detectedPlatforms,
              p.extraChunks,
            );
            return {
              existingPageId: existingPage?.id ?? null,
              changed: result.contentChanged || result.chunksWritten > 0,
              resultIsNew: result.isNew,
              resultSourceDocumentId: result.sourceDocumentId,
            };
          };
          // Distinct models embed concurrently; targets SHARING a model stay
          // serial within their group so the second target hits the Tier-1
          // embedding cache instead of racing a duplicate provider call.
          const byModel = new Map<string, number[]>();
          resolvedModels.forEach((rm, idx) => {
            const group = byModel.get(rm.model.id);
            if (group) group.push(idx);
            else byModel.set(rm.model.id, [idx]);
          });
          const outcomes: (ModelOutcome | null)[] = new Array<ModelOutcome | null>(
            resolvedModels.length,
          ).fill(null);
          const settled = await Promise.allSettled(
            [...byModel.values()].map(async (indices) => {
              for (const idx of indices) {
                if (abortController.signal.aborted) break;
                const rm = resolvedModels[idx]!;
                if (deadDataSourceIds.has(rm.dataSourceId)) continue;
                try {
                  outcomes[idx] = await processModel(rm);
                } catch (err) {
                  if (!(await isDeadTargetError(rm, err))) throw err;
                  markTargetDead(rm);
                }
              }
            }),
          );
          const firstFailure = settled.find((s) => s.status === "rejected");
          if (firstFailure && firstFailure.status === "rejected") throw firstFailure.reason;
          if (abortController.signal.aborted) return;
          for (const outcome of outcomes) {
            if (!outcome) continue;
            if (outcome.existingPageId) {
              isNewPage = false;
              sourceDocumentId ??= outcome.existingPageId;
            }
            if (outcome.changed) anyChanged = true;
            if (outcome.resultIsNew) isNewPage = true;
            sourceDocumentId ??= outcome.resultSourceDocumentId;
          }
          await db
            .insert(crawlRunPage)
            .values({
              crawlRunId: run.id,
              url: p.url,
              status: anyChanged ? "indexed" : "unchanged",
              isNewPage,
              sourceDocumentId,
            })
            .onConflictDoNothing({
              target: [crawlRunPage.crawlRunId, crawlRunPage.url],
            });
          if (anyChanged) {
            indexedCount += 1;
            pageStatus = "indexed";
          } else {
            unchangedCount += 1;
            pageStatus = "unchanged";
          }
        } catch (err) {
          if (abortController.signal.aborted || isAbortError(err)) return;
          const message = describeIndexingError(err);
          await db
            .insert(crawlRunPage)
            .values({
              crawlRunId: run.id,
              url: p.url,
              status: "indexing_error",
              errorMessage: message.slice(0, 4000),
            })
            .onConflictDoNothing({
              target: [crawlRunPage.crawlRunId, crawlRunPage.url],
            });
          indexingErrorCount += 1;
          pageStatus = "indexing_error";
          log.error({ err, url: p.url }, "page indexing failed; continuing");
        }
        for (const link of p.fileLinks) {
          if (!discoveredFiles.has(link.url)) {
            discoveredFiles.set(link.url, {
              ...link,
              linkedFromUrl: p.url,
              linkedFromTitle: p.title,
            });
          }
        }
        processedCount += 1;
        log.info(
          {
            url: p.url,
            status: pageStatus,
            pageMs: Date.now() - pageStartedAt,
            processedCount,
            indexedCount,
            unchangedCount,
            indexingErrorCount,
          },
          "page processed",
        );
        if (processedCount % 25 === 0) {
          log.info(
            { processedCount, indexedCount, unchangedCount, indexingErrorCount },
            "progress",
          );
        }
        await updateRunProgress();
      },

      async onUnchanged(u) {
        if (abortController.signal.aborted) return;
        touchedHtmlUrls.add(u.url);

        let anyIndexed = false;
        let sourceDocumentId: string | null = null;
        let representative: ExistingPageState | null = null;

        for (const rm of resolvedModels) {
          if (deadDataSourceIds.has(rm.dataSourceId)) continue;
          if (rm.pathPrefix && !isInSeedScope(rm.pathPrefix, u.url)) continue;
          const existingPage = await loadExistingPageState(rm.dataSourceId, u.url);
          if (!existingPage) continue;
          representative ??= existingPage;
          sourceDocumentId ??= existingPage.id;
          await markSourceDocumentSeenByUrl(rm.dataSourceId, u.url, run.id);

          const coveredModels = await modelsWithChunksForSourceDocument(rm.dataSourceId, u.url, [
            rm.model.id,
          ]);
          if (!coveredModels.has(rm.model.id)) {
            try {
              const result = await embedPageForModel(
                u.url,
                existingPage.title,
                existingPage.rawText,
                existingPage.contentHash,
                existingPage.etag,
                existingPage.lastModified,
                existingPage.publishedAt?.toISOString() ?? null,
                existingPage.modifiedAt?.toISOString() ?? null,
                existingPage.dateSources,
                rm,
                false,
                existingPage.metadata,
                undefined,
              );
              if (result.chunksWritten > 0 || result.contentChanged) anyIndexed = true;
              sourceDocumentId ??= result.sourceDocumentId;
            } catch (err) {
              if (abortController.signal.aborted || isAbortError(err)) break;
              if (await isDeadTargetError(rm, err)) {
                markTargetDead(rm);
                continue;
              }
              log.error({ err, url: u.url, modelId: rm.model.id }, "backfill embedding failed");
            }
          }
        }

        if (representative && source.indexLinkedFiles) {
          const parentIds = await db
            .select({ id: sourceDocument.id })
            .from(sourceDocument)
            .where(
              and(
                inArray(sourceDocument.dataSourceId, dataSourceIds),
                eq(sourceDocument.externalId, u.url),
              ),
            );
          if (parentIds.length > 0) {
            const linkedRows = await db
              .select({
                url: sourceDocument.externalId,
                title: sourceDocument.title,
                mimeType: sourceDocument.mimeType,
                linkedFromUrl: sql<string | null>`${sourceDocument.metadata}->>'linkedFromUrl'`,
                linkedFromTitle: sql<string | null>`${sourceDocument.metadata}->>'linkedFromTitle'`,
              })
              .from(sourceDocumentRelation)
              .innerJoin(
                sourceDocument,
                eq(sourceDocument.id, sourceDocumentRelation.childDocumentId),
              )
              .where(
                and(
                  inArray(
                    sourceDocumentRelation.parentDocumentId,
                    parentIds.map((row) => row.id),
                  ),
                  eq(sourceDocumentRelation.relationType, "attachment"),
                ),
              );
            for (const linked of linkedRows) {
              if (!discoveredFiles.has(linked.url)) {
                discoveredFiles.set(linked.url, {
                  url: linked.url,
                  mimeType: linked.mimeType,
                  anchorText: linked.title ?? linked.url,
                  linkedFromUrl: linked.linkedFromUrl ?? u.url,
                  linkedFromTitle: linked.linkedFromTitle,
                });
              }
            }
          }
        }

        // Same protection for crawled dataset files: an unchanged (304) page
        // re-extracts no fileLinks, so its known dataset attachments must be
        // re-marked as discovered or the post-run sweep would orphan them.
        // Re-adding them also re-enqueues the upsert — cheap, the content
        // hash gates a no-op.
        if (representative && source.indexLinkedDatasets) {
          const datasetRows = await db
            .select({
              url: uploadedFile.externalId,
              name: uploadedFile.name,
              mimeType: uploadedFile.mimeType,
              linkedFromUrl: uploadedFile.linkedFromUrl,
            })
            .from(uploadedFile)
            .where(
              and(
                inArray(uploadedFile.dataSourceId, dataSourceIds),
                eq(uploadedFile.linkedFromUrl, u.url),
              ),
            );
          for (const row of datasetRows) {
            if (row.url && !discoveredFiles.has(row.url)) {
              discoveredFiles.set(row.url, {
                url: row.url,
                mimeType: row.mimeType,
                anchorText: row.name,
                linkedFromUrl: row.linkedFromUrl ?? u.url,
                linkedFromTitle: null,
              });
            }
          }
        }

        if (anyIndexed) indexedCount += 1;
        else unchangedCount += 1;

        await db
          .insert(crawlRunPage)
          .values({
            crawlRunId: run.id,
            url: u.url,
            status: anyIndexed ? "indexed" : "unchanged",
            sourceDocumentId,
          })
          .onConflictDoNothing({
            target: [crawlRunPage.crawlRunId, crawlRunPage.url],
          });
        processedCount += 1;
        if (processedCount % 25 === 0) {
          log.info(
            { processedCount, indexedCount, unchangedCount, indexingErrorCount },
            "progress",
          );
        }
        await updateRunProgress();
      },

      async onFailed(f) {
        if (f.status === "http_error" && isRemovableHttpFailure(f.httpStatus)) {
          for (const dataSourceId of dataSourceIds) {
            await removeSourceDocumentByUrl(dataSourceId, f.url);
          }
        } else {
          nonRemovableFailedCount += 1;
          for (const dataSourceId of dataSourceIds) {
            await markSourceDocumentSeenByUrl(dataSourceId, f.url, run.id);
          }
        }
        await db
          .insert(crawlRunPage)
          .values({
            crawlRunId: run.id,
            url: f.url,
            status: f.status,
            httpStatus: f.httpStatus ?? null,
            errorMessage: f.errorMessage.slice(0, 4000),
          })
          .onConflictDoNothing({
            target: [crawlRunPage.crawlRunId, crawlRunPage.url],
          });
        failedCount += 1;
      },

      async onSkippedUnavailable(s) {
        // 404/410: the page is gone — drop any stale source document, mirroring
        // the removable-failure path. 401/403: auth-gated now, but the content
        // may still exist; keep the document and mark it seen so the post-run
        // prune doesn't treat it as an orphan.
        if (isRemovableHttpFailure(s.httpStatus)) {
          for (const dataSourceId of dataSourceIds) {
            await removeSourceDocumentByUrl(dataSourceId, s.url);
          }
        } else {
          for (const dataSourceId of dataSourceIds) {
            await markSourceDocumentSeenByUrl(dataSourceId, s.url, run.id);
          }
        }
        await db
          .insert(crawlRunPage)
          .values({
            crawlRunId: run.id,
            url: s.url,
            status: "skipped_unavailable",
            httpStatus: s.httpStatus,
          })
          .onConflictDoNothing({
            target: [crawlRunPage.crawlRunId, crawlRunPage.url],
          });
        skippedUnavailableCount += 1;
      },

      async onSkippedRobots(s) {
        let sourceDocumentId: string | null = null;
        for (const dataSourceId of dataSourceIds) {
          sourceDocumentId ??= await markSourceDocumentSeenByUrl(dataSourceId, s.url, run.id);
        }
        await db
          .insert(crawlRunPage)
          .values({
            crawlRunId: run.id,
            url: s.url,
            status: "skipped_robots",
            sourceDocumentId,
          })
          .onConflictDoNothing({
            target: [crawlRunPage.crawlRunId, crawlRunPage.url],
          });
      },
    });
    const skippedRobotsOutcome = outcome.skippedRobotsCount ?? 0;
    const robotsBlockedSeed = outcome.robotsBlockedSeed ?? false;

    // Persist the robots.txt snapshot the runner fetched so the Source detail
    // page can show it without re-fetching. `open_eplatform` returns null.
    if (outcome.robots && !robotsSnapshotPersisted) {
      await persistRobotsSnapshot(outcome.robots);
    }

    log.info(
      {
        okCount: outcome.okCount,
        unchangedCount: outcome.unchangedCount,
        failedCount: outcome.failedCount,
        skippedCount: outcome.skippedCount,
        skippedRobotsCount: skippedRobotsOutcome,
        skippedByContentType: outcome.skippedByContentType,
        skippedUnavailable: outcome.skippedUnavailableCount ?? 0,
      },
      "crawl finished",
    );

    // ---- 5. Linked-file discovery + orphan cleanup + enqueue ---------------
    let filesEnqueued = 0;
    let filesOrphaned = 0;
    let datasetsEnqueued = 0;
    let datasetsSkipped = 0;
    let datasetsOrphaned = 0;
    if (
      !abortController.signal.aborted &&
      touchedHtmlUrls.size > 0 &&
      // Enter with both toggles off too when links were discovered — the
      // skipped-datasets count is the operator's signal the opt-in exists.
      (source.indexLinkedFiles || source.indexLinkedDatasets || discoveredFiles.size > 0)
    ) {
      // Tabular links (csv/xlsx) take the dataset path (collection-owned
      // uploaded_file + tabular ingest, no chunks); everything else stays on
      // the document path (source_document + chunk + embed).
      const all = Array.from(discoveredFiles.values());
      const docFiles = all.filter((f) => getTabularKind(f.mimeType) === null);
      const tabularFiles = all.filter((f) => getTabularKind(f.mimeType) !== null);
      const touchedUrls = Array.from(touchedHtmlUrls);
      const maxFiles = Number(process.env.MAX_LINKED_FILES_PER_RUN ?? "50");

      const jobDataFor = (
        file: (typeof all)[number],
        rm: (typeof resolvedModels)[number],
      ): CrawlFileJobData => ({
        fileUrl: file.url,
        mimeType: file.mimeType,
        anchorText: file.anchorText,
        crawlSourceId: source.id,
        crawlRunId: run.id,
        embeddingModelId: rm.model.id,
        collectionId: rm.collectionId,
        dataSourceId: rm.dataSourceId,
        modelKey: rm.model.seq,
        providerCredentialId: rm.model.providerCredentialId,
        providerKind: rm.providerKind,
        modelName: rm.model.modelName,
        dim: rm.model.dim,
        chunkSize: rm.model.chunkSize,
        chunkOverlap: rm.model.chunkOverlap,
        passagePrefix: rm.model.passagePrefix,
        linkedFromUrl: file.linkedFromUrl,
        linkedFromTitle: file.linkedFromTitle,
      });

      if (source.indexLinkedFiles) {
        const discoveredUrls = new Set(docFiles.map((f) => f.url));

        const existingFilePages = await db
          .select({ id: sourceDocument.id, url: sourceDocument.externalId })
          .from(sourceDocumentRelation)
          .innerJoin(sourceDocument, eq(sourceDocument.id, sourceDocumentRelation.childDocumentId))
          .where(
            and(
              inArray(sourceDocument.dataSourceId, dataSourceIds),
              eq(sourceDocument.kind, "file"),
              eq(sourceDocumentRelation.relationType, "attachment"),
              sql`${sourceDocument.metadata}->>'linkedFromUrl' IN ${sql`(${sql.join(
                touchedUrls.map((url) => sql`${url}`),
                sql`, `,
              )})`}`,
            ),
          );
        for (const fp of existingFilePages) {
          if (!discoveredUrls.has(fp.url)) {
            await db.delete(sourceDocument).where(eq(sourceDocument.id, fp.id));
            filesOrphaned += 1;
          }
        }

        for (const file of docFiles.slice(0, maxFiles)) {
          for (const rm of resolvedModels) {
            if (deadDataSourceIds.has(rm.dataSourceId)) continue;
            // A sub-scope only ingests files linked from pages under its prefix.
            if (rm.pathPrefix && !isInSeedScope(rm.pathPrefix, file.linkedFromUrl)) continue;
            try {
              await enqueueCrawlFileIngest(jobDataFor(file, rm));
              filesEnqueued += 1;
            } catch (err) {
              log.error(
                { err, fileUrl: file.url, modelId: rm.model.id },
                "failed to enqueue crawl-file job",
              );
            }
          }
        }
      }

      if (tabularFiles.length > 0 && !source.indexLinkedDatasets) {
        // Discovered but not opted in — surfaced on the source detail so the
        // operator learns the toggle exists instead of the links vanishing.
        datasetsSkipped = tabularFiles.length;
      }

      if (source.indexLinkedDatasets) {
        const tabularUrls = new Set(tabularFiles.map((f) => f.url));

        // Orphan sweep, mirroring the document sweep's scoping: a dataset is
        // only orphaned when its LINKING page was re-crawled this run and no
        // longer links it. Datasets hanging off untouched pages are left alone.
        const existingDatasetFiles = await db
          .select({ id: uploadedFile.id, url: uploadedFile.externalId })
          .from(uploadedFile)
          .where(
            and(
              inArray(uploadedFile.dataSourceId, dataSourceIds),
              inArray(uploadedFile.linkedFromUrl, touchedUrls),
            ),
          );
        for (const df of existingDatasetFiles) {
          if (df.url && !tabularUrls.has(df.url)) {
            await deleteUploadedFile(df.id);
            datasetsOrphaned += 1;
          }
        }

        // One upsert per (file, data source) — datasets are model-free, so
        // dedupe what the per-model loop above would multiply.
        for (const file of tabularFiles.slice(0, maxFiles)) {
          const seenDataSources = new Set<string>();
          for (const rm of resolvedModels) {
            if (deadDataSourceIds.has(rm.dataSourceId)) continue;
            if (rm.pathPrefix && !isInSeedScope(rm.pathPrefix, file.linkedFromUrl)) continue;
            if (seenDataSources.has(rm.dataSourceId)) continue;
            seenDataSources.add(rm.dataSourceId);
            try {
              await enqueueCrawlFileIngest(jobDataFor(file, rm));
              datasetsEnqueued += 1;
            } catch (err) {
              log.error({ err, fileUrl: file.url }, "failed to enqueue crawl-dataset job");
            }
          }
        }
      }

      if (filesEnqueued > 0 || filesOrphaned > 0 || datasetsEnqueued > 0 || datasetsOrphaned > 0) {
        log.info(
          { filesEnqueued, filesOrphaned, datasetsEnqueued, datasetsSkipped, datasetsOrphaned },
          "linked-file processing",
        );
      }
    }

    // ---- 6. Finalize ----------------------------------------------------
    const [latestRunState] = await db
      .select({ status: crawlRun.status })
      .from(crawlRun)
      .where(eq(crawlRun.id, run.id))
      .limit(1);
    const wasCancelled = abortController.signal.aborted || latestRunState?.status === "cancelled";

    if (wasCancelled) {
      await db
        .update(crawlRun)
        .set({
          status: "cancelled",
          finishedAt: new Date(),
          pagesCount: indexedCount,
          filesEnqueued,
          datasetsEnqueued,
          datasetsSkipped,
          skippedByContentType: outcome.skippedByContentType,
          skippedByRobots: skippedRobotsOutcome,
          terminationReason: "cancelled",
        })
        .where(eq(crawlRun.id, run.id));
      await bumpNextRefreshAt(source.id, source.refreshIntervalMinutes, source.autoRefresh);
      if (newSitemapState) {
        await db
          .update(crawlSource)
          .set({ sitemapState: newSitemapState })
          .where(eq(crawlSource.id, source.id));
      }

      log.info(
        { indexedCount, unchangedCount, indexingErrorCount, fetchFailedCount: failedCount },
        "run cancelled by operator",
      );

      await recordAudit({
        action: "crawl.run.cancel",
        actorKind: "worker",
        actorRef: "crawl-worker",
        targetType: "crawl_run",
        targetId: run.id,
        params: {
          indexedCount,
          unchangedCount,
          indexingErrorCount,
          fetchFailedCount: failedCount,
        },
        result: "ok",
        latencyMs: Date.now() - startedAt,
      });
    } else {
      const hasErrors = nonRemovableFailedCount > 0 || indexingErrorCount > 0;
      let pagesPruned = 0;
      if (robotsBlockedSeed) {
        pagesPruned = 0;
      } else if (sitemapAllUrls && !sitemapUnchangedShortCircuit) {
        // When the sitemap-hash short-circuit fired we KNOW the URL set
        // hasn't changed — skip the prune query (it would touch every row
        // for nothing).
        pagesPruned = await pruneSourceDocumentsNotInSitemap(dataSourceIds, sitemapAllUrls);
      } else if (source.crawlType === "dcat") {
        // A fully-fetched catalog snapshot is authoritative about the dataset
        // set; a 304 touched nothing and a feed is delta-only (deletions
        // arrive as tombstones) — neither may prune.
        if (
          indexingErrorCount === 0 &&
          dcatRunInfo !== null &&
          (dcatRunInfo as DcatRunInfo).mode === "snapshot" &&
          !(dcatRunInfo as DcatRunInfo).notModified
        ) {
          pagesPruned = await pruneDcatDocumentsNotSeenInRun(dataSourceIds, run.id);
        }
      } else if (!sitemapAllUrls && indexingErrorCount === 0 && source.crawlType !== "feed") {
        // Feeds are a sliding window — an item scrolling out of the feed must
        // NOT delete its already-indexed entry. Skip the not-seen prune.
        pagesPruned = await pruneSourceDocumentsNotSeenInRun(dataSourceIds, run.id);
      }
      const terminationReason = robotsBlockedSeed
        ? "robots_blocked_seed"
        : sitemapUnchangedShortCircuit
          ? "sitemap_unchanged"
          : hasErrors
            ? "partial"
            : "ok";
      await db
        .update(crawlRun)
        .set({
          status: "completed",
          finishedAt: new Date(),
          pagesCount: indexedCount,
          filesEnqueued,
          datasetsEnqueued,
          datasetsSkipped,
          skippedByContentType: outcome.skippedByContentType,
          skippedByRobots: skippedRobotsOutcome,
          terminationReason,
        })
        .where(and(eq(crawlRun.id, run.id), eq(crawlRun.status, "running")));
      await bumpNextRefreshAt(source.id, source.refreshIntervalMinutes, source.autoRefresh);
      if (newSitemapState) {
        await db
          .update(crawlSource)
          .set({ sitemapState: newSitemapState })
          .where(eq(crawlSource.id, source.id));
      }

      log.info(
        {
          indexedCount,
          unchangedCount,
          indexingErrorCount,
          fetchFailedCount: failedCount,
          skippedUnavailableCount,
          filesEnqueued,
          filesOrphaned,
          pagesPruned,
        },
        "run completed",
      );

      await recordAudit({
        action: "crawl.run.finish",
        actorKind: "worker",
        actorRef: "crawl-worker",
        targetType: "crawl_run",
        targetId: run.id,
        params: {
          indexedCount,
          unchangedCount,
          indexingErrorCount,
          fetchFailedCount: failedCount,
          filesEnqueued,
          filesOrphaned,
          pagesPruned,
        },
        result: "ok",
        latencyMs: Date.now() - startedAt,
      });
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db
      .update(crawlRun)
      .set({
        status: "failed",
        finishedAt: new Date(),
        error: message.slice(0, 4000),
      })
      .where(and(eq(crawlRun.id, run.id), eq(crawlRun.status, "running")));
    await bumpNextRefreshAt(source.id, source.refreshIntervalMinutes, source.autoRefresh);
    if (newSitemapState) {
      await db
        .update(crawlSource)
        .set({ sitemapState: newSitemapState })
        .where(eq(crawlSource.id, source.id));
    }
    await recordAudit({
      action: "crawl.run.finish",
      actorKind: "worker",
      actorRef: "crawl-worker",
      targetType: "crawl_run",
      targetId: run.id,
      params: { crawlSourceId: source.id },
      result: "error",
      errorMessage: message.slice(0, 1000),
      latencyMs: Date.now() - startedAt,
    });
    throw err;
  } finally {
    clearInterval(cancelPoll);
    await clearCancelKey(runId);
    // Sync Tier-2 derived tables for every collection this source feeds.
    // Runs on completed / cancelled / failed alike (partial writes still need
    // reconciling); wrapped so a queue hiccup can't mask the run's outcome.
    try {
      await enqueueReconcileForCollections(linkRows.map((r) => r.collectionId));
    } catch (enqueueErr) {
      log.error(
        { err: enqueueErr instanceof Error ? enqueueErr.message : enqueueErr },
        "failed to enqueue derived-table reconcile",
      );
    }
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

/**
 * Postgres `foreign_key_violation` (23503), possibly wrapped — drizzle
 * surfaces postgres.js errors as the `cause` of a DrizzleQueryError, so the
 * code is matched anywhere on the (depth-capped) cause chain.
 */
function isForeignKeyViolation(err: unknown): boolean {
  let current: unknown = err;
  for (let depth = 0; current && depth < 5; depth++) {
    if ((current as { code?: unknown }).code === "23503") return true;
    current = (current as { cause?: unknown }).cause;
  }
  return false;
}

async function resolveHttpAuth(
  source: typeof crawlSource.$inferSelect,
): Promise<{ user: string; password: string } | null> {
  if (!source.httpAuthUser || !source.httpAuthPassEncrypted) return null;
  const password = decryptString(source.httpAuthPassEncrypted);
  return { user: source.httpAuthUser, password };
}

type DiscoveredFile = FileLink & {
  linkedFromUrl: string;
  linkedFromTitle: string | null;
};

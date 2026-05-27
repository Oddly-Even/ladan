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
  embeddingModel,
  page,
  providerCredential,
  sourcePage,
} from "@/lib/db/schema";
import { decryptString } from "@/lib/crypto/encryption";
import { logger } from "@/lib/logger";
import {
  runCrawl,
  type CacheHint,
  type CrawlOutcome,
  type CrawlRunnerInput,
} from "@/lib/crawler/crawl-runner";
import { loadSitemap } from "@/lib/crawler/sitemap";
import type { SitemapLoadResult } from "@/lib/crawler/sitemap";
import { isInSeedScope } from "@/lib/crawler/scope";
import { runOpenEplatformAsStreaming } from "@/lib/crawler/open-eplatform/streaming";
import { splitText } from "@/lib/indexer/chunking";
import { embedAll } from "@/lib/indexer/embedding";
import { persistPage, upsertPagePlatforms } from "@/lib/indexer/persistence";
import {
  deleteOrphanPages,
  markSourcePage,
  markSourcePageByUrl,
  pruneSourcePagesNotInSitemap,
  pruneSourcePagesNotSeenInRun,
  removeSourcePageByUrl,
} from "@/lib/indexer/source-pages";
import { embeddingModelForCredential } from "@/lib/providers/ai-sdk-factory";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { rowToEmbeddingPricing } from "@/lib/usage/pricing";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import { recordAudit } from "@/lib/audit/recorder";
import { loadConfig } from "@/lib/config";
import { enqueueCrawlFileIngest, type CrawlFileJobData } from "@/lib/queue/file-ingest-queue";
import { isCancelRequested, clearCancelKey } from "@/lib/queue/cancel";
import { isNonHtmlUrl, type FileLink } from "@/lib/crawler/file-links";

type MemorySnapshot = {
  rssMb: number;
  heapTotalMb: number;
  heapUsedMb: number;
  externalMb: number;
  arrayBuffersMb: number;
};

function bytesToMb(bytes: number): number {
  return Math.round(bytes / 1024 / 1024);
}

function memorySnapshot(): MemorySnapshot {
  const memory = process.memoryUsage();
  return {
    rssMb: bytesToMb(memory.rss),
    heapTotalMb: bytesToMb(memory.heapTotal),
    heapUsedMb: bytesToMb(memory.heapUsed),
    externalMb: bytesToMb(memory.external),
    arrayBuffersMb: bytesToMb(memory.arrayBuffers),
  };
}

function runBunGc(force: boolean): boolean {
  const bun = (globalThis as typeof globalThis & { Bun?: { gc?: (force?: boolean) => void } }).Bun;
  if (typeof bun?.gc !== "function") return false;
  bun.gc(force);
  return true;
}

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
  counts: { indexed: number; unchanged: number; failed: number; indexingError: number };
}> {
  const rows = await db
    .select({ url: crawlRunPage.url, status: crawlRunPage.status })
    .from(crawlRunPage)
    .where(eq(crawlRunPage.crawlRunId, runId));

  const urls = new Set<string>();
  const counts = { indexed: 0, unchanged: 0, failed: 0, indexingError: 0 };
  for (const r of rows) {
    urls.add(r.url);
    if (r.status === "indexed") counts.indexed++;
    else if (r.status === "unchanged") counts.unchanged++;
    else if (r.status === "indexing_error") counts.indexingError++;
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
  crawlSourceId: string,
  urls?: string[],
): Promise<Map<string, CacheHint>> {
  const map = new Map<string, CacheHint>();
  if (urls && urls.length === 0) return map;

  const rows = await db
    .select({ url: page.url, etag: page.etag, lastModified: page.lastModified })
    .from(sourcePage)
    .innerJoin(page, eq(page.id, sourcePage.pageId))
    .where(
      and(eq(sourcePage.crawlSourceId, crawlSourceId), ...(urls ? [inArray(page.url, urls)] : [])),
    );
  for (const r of rows) {
    if (r.etag || r.lastModified) {
      map.set(r.url, { etag: r.etag, lastModified: r.lastModified });
    }
  }
  return map;
}

async function loadPageFetchedAtForSource(
  crawlSourceId: string,
  urls: string[],
): Promise<Map<string, Date>> {
  if (urls.length === 0) return new Map();
  const rows = await db
    .select({ url: page.url, fetchedAt: page.fetchedAt })
    .from(sourcePage)
    .innerJoin(page, eq(page.id, sourcePage.pageId))
    .where(and(eq(sourcePage.crawlSourceId, crawlSourceId), inArray(page.url, urls)));
  const map = new Map<string, Date>();
  for (const r of rows) {
    map.set(r.url, r.fetchedAt);
  }
  return map;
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
): Promise<void> {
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
};

async function loadExistingPageState(url: string): Promise<ExistingPageState | null> {
  const [row] = await db
    .select({
      id: page.id,
      contentHash: page.contentHash,
      title: page.title,
    })
    .from(page)
    .where(eq(page.url, url))
    .limit(1);
  return row ?? null;
}

async function pageHasChunksForModel(pageId: string, embeddingModelId: string): Promise<boolean> {
  const [row] = await db
    .select({ id: chunk.id })
    .from(chunk)
    .where(and(eq(chunk.pageId, pageId), eq(chunk.embeddingModelId, embeddingModelId)))
    .limit(1);
  return row !== undefined;
}

async function modelsWithChunksForPage(pageId: string, modelIds: string[]): Promise<Set<string>> {
  if (modelIds.length === 0) return new Set();
  const rows = await db
    .select({ modelId: chunk.embeddingModelId })
    .from(chunk)
    .where(and(eq(chunk.pageId, pageId), inArray(chunk.embeddingModelId, modelIds)))
    .groupBy(chunk.embeddingModelId);
  return new Set(rows.map((r) => r.modelId));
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
  crawlSourceId: string,
  crawlRunId: string,
  urls: string[],
): Promise<number> {
  if (urls.length === 0) return 0;
  const rows = await db
    .select({ id: page.id, url: page.url })
    .from(sourcePage)
    .innerJoin(page, eq(page.id, sourcePage.pageId))
    .where(and(eq(sourcePage.crawlSourceId, crawlSourceId), inArray(page.url, urls)));
  if (rows.length === 0) return 0;

  const now = new Date();
  for (const row of rows) {
    await markSourcePage(crawlSourceId, row.id, crawlRunId);
  }

  const batchSize = 500;
  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize);
    await db
      .insert(crawlRunPage)
      .values(
        batch.map((p) => ({
          crawlRunId,
          url: p.url,
          status: "unchanged" as const,
          pageId: p.id,
          recordedAt: now,
        })),
      )
      .onConflictDoNothing({
        target: [crawlRunPage.crawlRunId, crawlRunPage.url],
      });
  }

  return rows.length;
}

export async function processCrawlRun(runId: string, deps: ProcessRunDeps = {}): Promise<void> {
  const log = logger.child({ runId });

  // ---- 1. Load context ----------------------------------------------------
  const [runRow] = await db.select().from(crawlRun).where(eq(crawlRun.id, runId)).limit(1);
  if (!runRow) throw new Error(`crawl_run ${runId} not found`);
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
    throw new Error(`crawl_source ${runRow.crawlSourceId} not found (orphaned crawl_run ${runId})`);
  }

  // Load ALL (model, collection) pairs — a source may be linked to
  // multiple collections with different embedding models. The crawl is
  // source-level; embedding is per-model.
  const linkRows = await db
    .select({
      model: embeddingModel,
      collectionId: collection.id,
      providerKind: providerCredential.kind,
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

  // Deduplicate by model ID — two collections can share the same model.
  const modelTargets = new Map<
    string,
    { model: (typeof linkRows)[0]["model"]; collectionId: string; providerKind: string }
  >();
  for (const row of linkRows) {
    if (!modelTargets.has(row.model.id)) {
      modelTargets.set(row.model.id, row);
    }
  }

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
      modelCount: modelTargets.size,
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
      providerKind: (typeof linkRows)[0]["providerKind"];
      embedder: EmbeddingModelV3;
    };
    const resolvedModels: ResolvedModel[] = [];
    for (const target of modelTargets.values()) {
      const embedder: EmbeddingModelV3 = deps.embeddingModelFactory
        ? await deps.embeddingModelFactory(
            target.model.providerCredentialId,
            target.model.modelName,
          )
        : await defaultEmbedderFactory(target.model.providerCredentialId, target.model.modelName);
      resolvedModels.push({
        model: target.model,
        collectionId: target.collectionId,
        providerKind: target.providerKind as ResolvedModel["providerKind"],
        embedder,
      });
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

    if (source.crawlType === "sitemap" && !deps.force) {
      const result = await loadSitemap(source.url);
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
      if (
        prevState &&
        prevState.hash === result.hash &&
        result.entries.length > 0 &&
        result.errors.length === 0 &&
        everyEntryHasLastmod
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
        const pageFetchedAt = await loadPageFetchedAtForSource(source.id, sitemapAllUrls);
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
      : await loadCacheHintsForSource(source.id, sitemapUrls ?? sitemapAllUrls);
    const isFirstCrawl = !cacheHints || cacheHints.size === 0;

    let indexedCount = resume.counts.indexed;
    let unchangedCount = resume.counts.unchanged;
    let indexingErrorCount = resume.counts.indexingError;
    let failedCount = resume.counts.failed;
    let nonRemovableFailedCount = resume.counts.failed;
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
      extraChunks?: string[],
    ): Promise<{ contentChanged: boolean; isNew: boolean; pageId: string; chunksWritten: number }> {
      const chunkHeader = `# ${chunkHeaderLabel(title, url)}\n\n`;
      if (rawText.length > config.CRAWL_LARGE_PAGE_TEXT_WARN_CHARS) {
        log.warn(
          {
            url,
            chars: rawText.length,
            warnChars: config.CRAWL_LARGE_PAGE_TEXT_WARN_CHARS,
          },
          "large crawl page text will be embedded in windows",
        );
      }

      const splitInputs = [rawText, ...(extraChunks ?? [])];
      const chunkLists = await Promise.all(
        splitInputs.map((text) =>
          splitText(text, {
            chunkSize: rm.model.chunkSize,
            chunkOverlap: rm.model.chunkOverlap,
          }),
        ),
      );
      const rawChunks = chunkLists.flat();
      const chunks = rawChunks.map((c) => chunkHeader + c);
      const chunkWindowSize = config.CRAWL_EMBED_CHUNK_WINDOW_SIZE;
      const chunkWindows = Math.max(1, Math.ceil(chunks.length / chunkWindowSize));
      log.info(
        {
          url,
          chunks: chunks.length,
          chunkWindows,
          chunkWindowSize,
          model: rm.model.modelName,
          embedBatchSize: config.CRAWL_EMBED_BATCH_SIZE,
        },
        "embedding",
      );
      const embedStart = Date.now();
      const embedResult = await withLlmSpan("crawl-embed", async () => {
        const embeddings: number[][] = [];
        let inputTokens = 0;
        let embedLatencyMs = 0;

        for (let offset = 0; offset < chunks.length; offset += chunkWindowSize) {
          const windowChunks = chunks.slice(offset, offset + chunkWindowSize);
          const windowIndex = Math.floor(offset / chunkWindowSize) + 1;
          log.info(
            {
              url,
              model: rm.model.modelName,
              chunkWindow: windowIndex,
              chunkWindows,
              chunks: windowChunks.length,
            },
            "embedding chunk window start",
          );
          const r = await embedAll(
            windowChunks,
            rm.embedder,
            rm.model.passagePrefix,
            "crawl-embed",
            {
              crawlRunId: run.id,
              collectionId: rm.collectionId,
            },
            {
              abortSignal: abortController.signal,
              batchSize: config.CRAWL_EMBED_BATCH_SIZE,
              onBatch: (event) => {
                log.info(
                  {
                    url,
                    model: rm.model.modelName,
                    chunkWindow: windowIndex,
                    chunkWindows,
                    batch: event.index,
                    batches: event.total,
                    batchSize: event.size,
                    batchMs: event.latencyMs,
                  },
                  event.status === "start" ? "embedding batch start" : "embedding batch done",
                );
              },
            },
          );
          embeddings.push(...r.embeddings);
          inputTokens += r.inputTokens;
          embedLatencyMs += r.latencyMs;
          log.info(
            {
              url,
              model: rm.model.modelName,
              chunkWindow: windowIndex,
              chunkWindows,
              chunks: windowChunks.length,
              embedMs: r.latencyMs,
            },
            "embedding chunk window done",
          );
        }
        await recordLlmUsage({
          kind: "embed",
          provider: rm.providerKind,
          modelKind: "embedding",
          modelId: rm.model.id,
          modelName: rm.model.modelName,
          pricing: rowToEmbeddingPricing(rm.model),
          tokens: { inputTokens },
          latencyMs: embedLatencyMs,
          attribution: {
            phase: "crawl-embed",
            crawlRunId: run.id,
            collectionId: rm.collectionId,
          },
        });
        return {
          embeddings,
          inputTokens,
          latencyMs: embedLatencyMs,
        };
      });
      log.info({ url, embedMs: Date.now() - embedStart }, "embed done");
      return persistPage({
        page: {
          url,
          title,
          rawText,
          contentHash,
          etag,
          lastModified,
          metadata: metadata ?? null,
        },
        chunks,
        embeddings: embedResult.embeddings,
        embeddingModelId: rm.model.id,
        dim: rm.model.dim,
        force,
      });
    }

    async function updateRunProgress() {
      await db.update(crawlRun).set({ pagesCount: indexedCount }).where(eq(crawlRun.id, run.id));
    }

    if (!isResume && sitemapSkippedUrls.length > 0) {
      const skippedCount = await markKnownUrlsUnchanged(source.id, run.id, sitemapSkippedUrls);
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

    // Open ePlatform sources go through the streaming adapter; everything
    // else uses the generic Crawlee runner (or the test-injected override).
    const crawler =
      source.crawlType === "open_eplatform"
        ? runOpenEplatformAsStreaming
        : (deps.runCrawl ?? runCrawl);
    const outcome = await crawler({
      seedUrl: source.url,
      crawlType: source.crawlType,
      depth: source.depth,
      httpAuth,
      cacheHints,
      sitemapUrls,
      skipUrls: isResume ? resume.urls : undefined,
      maxRequestsPerMinute: isFirstCrawl ? config.CRAWL_RATE_INITIAL : config.CRAWL_RATE_REFRESH,
      signal: abortController.signal,

      async onPage(p) {
        if (abortController.signal.aborted) return;
        const pageStartedAt = Date.now();
        let pageStatus: "indexed" | "unchanged" | "indexing_error" = "unchanged";
        log.info({ url: p.url }, "processing page");
        try {
          touchedHtmlUrls.add(p.url);
          // Fold structured metadata into the hash so a metadata-only edit
          // (e.g. an Open ePlatform category rename) re-triggers chunk
          // replacement — the indexed text doesn't change but the search
          // index needs to see the new category, requires_login flag, etc.
          // Generic crawls leave `metadata` undefined and hash on rawText
          // alone, matching the legacy behaviour byte-for-byte.
          const hashInput = p.metadata
            ? `${p.rawText}\n---metadata---\n${JSON.stringify(p.metadata)}`
            : p.rawText;
          const contentHash = createHash("sha256").update(hashInput).digest();
          const existingPage = await loadExistingPageState(p.url);
          const pageContentChanged =
            deps.force ||
            !existingPage ||
            !existingPage.contentHash.equals(contentHash) ||
            existingPage.title !== p.title;
          let anyChanged = false;
          let isNewPage = !existingPage;
          let pageId = existingPage?.id;
          for (const rm of resolvedModels) {
            if (abortController.signal.aborted) break;
            if (
              !pageContentChanged &&
              pageId &&
              (await pageHasChunksForModel(pageId, rm.model.id))
            ) {
              continue;
            }
            const result = await embedPageForModel(
              p.url,
              p.title,
              p.rawText,
              contentHash,
              p.etag,
              p.lastModified,
              rm,
              Boolean(pageContentChanged),
              p.metadata,
              p.extraChunks,
            );
            if (result.contentChanged || result.chunksWritten > 0) anyChanged = true;
            if (result.isNew) isNewPage = true;
            pageId = result.pageId;
          }
          if (!pageId && existingPage) pageId = existingPage.id;
          if (!anyChanged && pageId) {
            await db
              .update(page)
              .set({
                fetchedAt: new Date(),
                etag: p.etag,
                lastModified: p.lastModified,
              })
              .where(eq(page.id, pageId));
          }
          if (pageId) {
            await markSourcePage(source.id, pageId, run.id);
            // Mirror per-page detector matches into `page_platform`.
            // Empty matches still call through so stale rows from a
            // previous crawl that no longer fire get pruned.
            await upsertPagePlatforms(pageId, p.detectedPlatforms ?? []);
          }
          await db
            .insert(crawlRunPage)
            .values({
              crawlRunId: run.id,
              url: p.url,
              status: anyChanged ? "indexed" : "unchanged",
              isNewPage,
              pageId: pageId ?? null,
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
          const message = err instanceof Error ? err.message : String(err);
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
        const memory = memorySnapshot();
        log.info(
          {
            url: p.url,
            status: pageStatus,
            pageMs: Date.now() - pageStartedAt,
            processedCount,
            indexedCount,
            unchangedCount,
            indexingErrorCount,
            memory,
          },
          "page processed",
        );
        const warnRssMb = bytesToMb(config.CRAWL_MEMORY_WARN_RSS_BYTES);
        const shouldForceGc = config.CRAWL_MEMORY_WARN_RSS_BYTES > 0 && memory.rssMb >= warnRssMb;
        const shouldPeriodicGc =
          config.CRAWL_GC_EVERY_PAGES > 0 && processedCount % config.CRAWL_GC_EVERY_PAGES === 0;
        if (shouldForceGc || shouldPeriodicGc) {
          const beforeGc = memory;
          const forced = shouldForceGc;
          const gcTriggered = runBunGc(forced);
          const afterGc = memorySnapshot();
          log[shouldForceGc ? "warn" : "info"](
            {
              processedCount,
              forced,
              gcTriggered,
              beforeGc,
              afterGc,
              warnRssMb,
            },
            shouldForceGc ? "crawler memory high; gc attempted" : "crawler periodic gc attempted",
          );
        }
        if (processedCount % 25 === 0) {
          log.info(
            { processedCount, indexedCount, unchangedCount, indexingErrorCount, memory },
            "progress",
          );
        }
        await updateRunProgress();
      },

      async onUnchanged(u) {
        if (abortController.signal.aborted) return;
        touchedHtmlUrls.add(u.url);

        const [existingPage] = await db
          .update(page)
          .set({ fetchedAt: new Date() })
          .where(eq(page.url, u.url))
          .returning({ id: page.id, rawText: page.rawText, title: page.title });

        let anyIndexed = false;

        if (existingPage) {
          await markSourcePage(source.id, existingPage.id, run.id);

          const modelIds = resolvedModels.map((rm) => rm.model.id);
          const coveredModels = await modelsWithChunksForPage(existingPage.id, modelIds);
          const missingModels = resolvedModels.filter((rm) => !coveredModels.has(rm.model.id));

          if (missingModels.length > 0) {
            const contentHash = createHash("sha256").update(existingPage.rawText).digest();
            for (const rm of missingModels) {
              if (abortController.signal.aborted) break;
              try {
                const result = await embedPageForModel(
                  u.url,
                  existingPage.title,
                  existingPage.rawText,
                  contentHash,
                  null,
                  null,
                  rm,
                  false,
                );
                if (result.chunksWritten > 0 || result.contentChanged) anyIndexed = true;
              } catch (err) {
                if (abortController.signal.aborted || isAbortError(err)) break;
                log.error({ err, url: u.url, modelId: rm.model.id }, "backfill embedding failed");
              }
            }
          }
          if (abortController.signal.aborted) return;

          if (source.indexLinkedFiles) {
            const linkedRows = await db
              .select({
                url: page.url,
                title: page.title,
                mimeType: page.mimeType,
                linkedFromUrl: page.linkedFromUrl,
                linkedFromTitle: page.linkedFromTitle,
              })
              .from(sourcePage)
              .innerJoin(page, eq(page.id, sourcePage.pageId))
              .where(
                and(
                  eq(sourcePage.crawlSourceId, source.id),
                  eq(page.linkedFromUrl, u.url),
                  sql`${page.mimeType} != 'text/html'`,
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

        if (anyIndexed) indexedCount += 1;
        else unchangedCount += 1;

        await db
          .insert(crawlRunPage)
          .values({
            crawlRunId: run.id,
            url: u.url,
            status: anyIndexed ? "indexed" : "unchanged",
            pageId: existingPage?.id ?? null,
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
          await removeSourcePageByUrl(source.id, f.url);
          await deleteOrphanPages();
        } else {
          nonRemovableFailedCount += 1;
          await markSourcePageByUrl(source.id, f.url, run.id);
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
    });

    log.info(
      {
        okCount: outcome.okCount,
        unchangedCount: outcome.unchangedCount,
        failedCount: outcome.failedCount,
        skippedCount: outcome.skippedCount,
        skippedByContentType: outcome.skippedByContentType,
      },
      "crawl finished",
    );

    // ---- 5. Linked-file discovery + orphan cleanup + enqueue ---------------
    let filesEnqueued = 0;
    let filesOrphaned = 0;
    if (!abortController.signal.aborted && source.indexLinkedFiles && touchedHtmlUrls.size > 0) {
      const discovered = Array.from(discoveredFiles.values());
      const discoveredUrls = new Set(discovered.map((f) => f.url));
      const touchedUrls = Array.from(touchedHtmlUrls);

      const existingFilePages = await db
        .select({ id: page.id, url: page.url })
        .from(sourcePage)
        .innerJoin(page, eq(page.id, sourcePage.pageId))
        .where(
          and(
            eq(sourcePage.crawlSourceId, source.id),
            sql`${page.mimeType} != 'text/html'`,
            inArray(page.linkedFromUrl, touchedUrls),
          ),
        );
      for (const fp of existingFilePages) {
        if (!discoveredUrls.has(fp.url)) {
          await db
            .delete(sourcePage)
            .where(and(eq(sourcePage.crawlSourceId, source.id), eq(sourcePage.pageId, fp.id)));
          filesOrphaned += 1;
        }
      }
      if (filesOrphaned > 0) await deleteOrphanPages();

      const maxFiles = Number(process.env.MAX_LINKED_FILES_PER_RUN ?? "50");
      for (const file of discovered.slice(0, maxFiles)) {
        for (const rm of resolvedModels) {
          try {
            const jobData: CrawlFileJobData = {
              fileUrl: file.url,
              mimeType: file.mimeType,
              anchorText: file.anchorText,
              crawlSourceId: source.id,
              crawlRunId: run.id,
              embeddingModelId: rm.model.id,
              providerCredentialId: rm.model.providerCredentialId,
              providerKind: rm.providerKind,
              modelName: rm.model.modelName,
              dim: rm.model.dim,
              chunkSize: rm.model.chunkSize,
              chunkOverlap: rm.model.chunkOverlap,
              passagePrefix: rm.model.passagePrefix,
              linkedFromUrl: file.linkedFromUrl,
              linkedFromTitle: file.linkedFromTitle,
            };
            await enqueueCrawlFileIngest(jobData);
            filesEnqueued += 1;
          } catch (err) {
            log.error(
              { err, fileUrl: file.url, modelId: rm.model.id },
              "failed to enqueue crawl-file job",
            );
          }
        }
      }

      if (filesEnqueued > 0 || filesOrphaned > 0) {
        log.info({ filesEnqueued, filesOrphaned }, "linked-file processing");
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
          skippedByContentType: outcome.skippedByContentType,
          terminationReason: "cancelled",
        })
        .where(eq(crawlRun.id, run.id));
      await bumpNextRefreshAt(source.id, source.refreshIntervalMinutes);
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
      if (sitemapAllUrls && !sitemapUnchangedShortCircuit) {
        // When the sitemap-hash short-circuit fired we KNOW the URL set
        // hasn't changed — skip the prune query (it would touch every row
        // for nothing).
        pagesPruned = await pruneSourcePagesNotInSitemap(source.id, sitemapAllUrls);
      } else if (!sitemapAllUrls && indexingErrorCount === 0 && nonRemovableFailedCount === 0) {
        pagesPruned = await pruneSourcePagesNotSeenInRun(source.id, run.id);
      }
      const terminationReason = sitemapUnchangedShortCircuit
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
          skippedByContentType: outcome.skippedByContentType,
          terminationReason,
        })
        .where(and(eq(crawlRun.id, run.id), eq(crawlRun.status, "running")));
      await bumpNextRefreshAt(source.id, source.refreshIntervalMinutes);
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
    await bumpNextRefreshAt(source.id, source.refreshIntervalMinutes);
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
  }
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === "AbortError";
}

async function defaultEmbedderFactory(
  credentialId: string,
  modelName: string,
): Promise<EmbeddingModelV3> {
  const cred = await loadProviderCredential(credentialId);
  if (!cred) throw new Error(`provider_credential ${credentialId} not found`);
  return embeddingModelForCredential(cred, modelName);
}

async function resolveHttpAuth(
  source: typeof crawlSource.$inferSelect,
): Promise<{ user: string; password: string } | null> {
  if (!source.httpAuthUser || !source.httpAuthPassEncrypted) return null;
  const password = decryptString(source.httpAuthPassEncrypted);
  return { user: source.httpAuthUser, password };
}

/**
 * Label to prepend to every chunk so the embedding carries the page's
 * entity context. Prefers the extracted page title; falls back to the URL
 * hostname when extraction returned no title (listing pages, sitemaps).
 */
function chunkHeaderLabel(title: string | null, url: string): string {
  const trimmed = title?.trim();
  if (trimmed) return trimmed;
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

type DiscoveredFile = FileLink & {
  linkedFromUrl: string;
  linkedFromTitle: string | null;
};

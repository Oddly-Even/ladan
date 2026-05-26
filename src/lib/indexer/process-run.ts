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
import { eq, sql } from "drizzle-orm";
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
} from "@/lib/db/schema";
import { decryptString } from "@/lib/crypto/encryption";
import { logger } from "@/lib/logger";
import {
  runCrawl,
  type CacheHint,
  type CrawlOutcome,
  type CrawlRunnerInput,
} from "@/lib/crawler/crawl-runner";
import { loadSitemapData } from "@/lib/crawler/sitemap";
import { splitText } from "@/lib/indexer/chunking";
import { embedAll } from "@/lib/indexer/embedding";
import { persistPage } from "@/lib/indexer/persistence";
import { embeddingModelForCredential } from "@/lib/providers/ai-sdk-factory";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { rowToEmbeddingPricing } from "@/lib/usage/pricing";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import { recordAudit } from "@/lib/audit/recorder";
import { loadConfig } from "@/lib/config";
import { enqueueCrawlFileIngest, type CrawlFileJobData } from "@/lib/queue/file-ingest-queue";
import { isCancelRequested, clearCancelKey } from "@/lib/queue/cancel";
import type { FileLink } from "@/lib/crawler/file-links";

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
async function loadCacheHintsForSource(crawlSourceId: string): Promise<Map<string, CacheHint>> {
  const rows = await db
    .select({ url: page.url, etag: page.etag, lastModified: page.lastModified })
    .from(page)
    .where(eq(page.sourceCrawlSourceId, crawlSourceId));
  const map = new Map<string, CacheHint>();
  for (const r of rows) {
    if (r.etag || r.lastModified) {
      map.set(r.url, { etag: r.etag, lastModified: r.lastModified });
    }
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

export async function processCrawlRun(runId: string, deps: ProcessRunDeps = {}): Promise<void> {
  const log = logger.child({ runId });

  // ---- 1. Load context ----------------------------------------------------
  const [runRow] = await db.select().from(crawlRun).where(eq(crawlRun.id, runId)).limit(1);
  if (!runRow) throw new Error(`crawl_run ${runId} not found`);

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
  await db
    .update(crawlRun)
    .set({ status: "running", ...(isResume ? {} : { startedAt: new Date() }) })
    .where(eq(crawlRun.id, run.id));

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
    abortController.abort();
  }
  const cancelPoll = setInterval(async () => {
    if (await isCancelRequested(runId)) {
      abortController.abort();
      clearInterval(cancelPoll);
    }
  }, 5_000);

  let newSitemapHash: string | undefined;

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
    const cacheHints = deps.force ? undefined : await loadCacheHintsForSource(source.id);
    const isFirstCrawl = !cacheHints || cacheHints.size === 0;
    const config = loadConfig();

    // ---- 4a. Sitemap short-circuit + lastmod filtering --------------------
    let sitemapUrls: string[] | undefined;

    if (source.crawlType === "sitemap" && !deps.force) {
      const sitemapData = await loadSitemapData(source.url);
      newSitemapHash = sitemapData.hash;

      if (source.sitemapHash && sitemapData.hash === source.sitemapHash) {
        log.info({ urlCount: sitemapData.entries.length }, "sitemap unchanged, skipping crawl");
        const existingPages = await db
          .select({ id: page.id, url: page.url })
          .from(page)
          .where(eq(page.sourceCrawlSourceId, source.id));

        if (existingPages.length > 0) {
          const batchSize = 500;
          for (let i = 0; i < existingPages.length; i += batchSize) {
            const batch = existingPages.slice(i, i + batchSize);
            await db
              .insert(crawlRunPage)
              .values(
                batch.map((p) => ({
                  crawlRunId: run.id,
                  url: p.url,
                  status: "unchanged" as const,
                  pageId: p.id,
                })),
              )
              .onConflictDoNothing({
                target: [crawlRunPage.crawlRunId, crawlRunPage.url],
              });
          }
        }

        await db
          .update(crawlRun)
          .set({
            status: "completed",
            finishedAt: new Date(),
            pagesCount: 0,
            terminationReason: "sitemap_unchanged",
          })
          .where(eq(crawlRun.id, run.id));
        await bumpNextRefreshAt(source.id, source.refreshIntervalMinutes);

        await recordAudit({
          action: "crawl.run.finish",
          actorKind: "worker",
          actorRef: "crawl-worker",
          targetType: "crawl_run",
          targetId: run.id,
          params: {
            crawlSourceId: source.id,
            unchangedCount: existingPages.length,
            terminationReason: "sitemap_unchanged",
          },
          result: "ok",
          latencyMs: Date.now() - startedAt,
        });
        return;
      }

      if (source.sitemapHash) {
        const pageRows = await db
          .select({ url: page.url, fetchedAt: page.fetchedAt })
          .from(page)
          .where(eq(page.sourceCrawlSourceId, source.id));
        const pageFetchedAt = new Map(pageRows.map((r) => [r.url, r.fetchedAt]));

        const allUrls = sitemapData.entries.map((e) => e.url);
        const filteredUrls = sitemapData.entries
          .filter((e) => {
            if (!e.lastmod) return true;
            const fetched = pageFetchedAt.get(e.url);
            if (!fetched) return true;
            return e.lastmod > fetched;
          })
          .map((e) => e.url);

        const skippedByLastmod = allUrls.length - filteredUrls.length;
        if (skippedByLastmod > 0) {
          log.info(
            { skippedByLastmod, toFetch: filteredUrls.length, total: allUrls.length },
            "filtered by sitemap lastmod",
          );
        }
        sitemapUrls = filteredUrls;
      } else {
        sitemapUrls = sitemapData.entries.map((e) => e.url);
      }
    }

    let indexedCount = resume.counts.indexed;
    let unchangedCount = resume.counts.unchanged;
    let indexingErrorCount = resume.counts.indexingError;
    let failedCount = resume.counts.failed;
    let processedCount = resume.urls.size;
    const discoveredFiles = new Map<string, DiscoveredFile>();

    async function embedPageForModel(
      url: string,
      title: string | null,
      rawText: string,
      contentHash: Buffer,
      etag: string | null,
      lastModified: string | null,
      rm: ResolvedModel,
    ): Promise<{ contentChanged: boolean; isNew: boolean; pageId: string }> {
      const chunkHeader = `# ${chunkHeaderLabel(title, url)}\n\n`;
      const rawChunks = await splitText(rawText, {
        chunkSize: rm.model.chunkSize,
        chunkOverlap: rm.model.chunkOverlap,
      });
      const chunks = rawChunks.map((c) => chunkHeader + c);
      const embedResult = await withLlmSpan("crawl-embed", async () => {
        const r = await embedAll(chunks, rm.embedder, rm.model.passagePrefix, "crawl-embed", {
          crawlRunId: run.id,
          collectionId: rm.collectionId,
        });
        await recordLlmUsage({
          kind: "embed",
          provider: rm.providerKind,
          modelKind: "embedding",
          modelId: rm.model.id,
          modelName: rm.model.modelName,
          pricing: rowToEmbeddingPricing(rm.model),
          tokens: { inputTokens: r.inputTokens },
          latencyMs: r.latencyMs,
          attribution: {
            phase: "crawl-embed",
            crawlRunId: run.id,
            collectionId: rm.collectionId,
          },
        });
        return r;
      });
      return persistPage({
        page: {
          url,
          title,
          rawText,
          contentHash,
          sourceCrawlSourceId: source.id,
          etag,
          lastModified,
        },
        chunks,
        embeddings: embedResult.embeddings,
        embeddingModelId: rm.model.id,
        dim: rm.model.dim,
        force: deps.force,
      });
    }

    async function updateRunProgress() {
      await db.update(crawlRun).set({ pagesCount: indexedCount }).where(eq(crawlRun.id, run.id));
    }

    const crawler = deps.runCrawl ?? runCrawl;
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
        try {
          const contentHash = createHash("sha256").update(p.rawText).digest();
          let anyChanged = false;
          let isNewPage = false;
          let pageId: string | undefined;
          for (const rm of resolvedModels) {
            const result = await embedPageForModel(
              p.url,
              p.title,
              p.rawText,
              contentHash,
              p.etag,
              p.lastModified,
              rm,
            );
            if (result.contentChanged) anyChanged = true;
            if (result.isNew) isNewPage = true;
            pageId = result.pageId;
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
          if (anyChanged) indexedCount += 1;
          else unchangedCount += 1;
        } catch (err) {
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
        if (processedCount % 25 === 0) {
          log.info(
            { processedCount, indexedCount, unchangedCount, indexingErrorCount },
            "progress",
          );
        }
        await updateRunProgress();
      },

      async onUnchanged(u) {
        await db.update(page).set({ fetchedAt: new Date() }).where(eq(page.url, u.url));
        const [existingPage] = await db
          .select({ id: page.id, rawText: page.rawText, title: page.title })
          .from(page)
          .where(eq(page.url, u.url))
          .limit(1);

        let anyIndexed = false;

        if (existingPage) {
          const contentHash = createHash("sha256").update(existingPage.rawText).digest();
          for (const rm of resolvedModels) {
            const [hasChunks] = await db
              .select({ id: chunk.id })
              .from(chunk)
              .where(
                sql`${chunk.pageId} = ${existingPage.id} AND ${chunk.embeddingModelId} = ${rm.model.id}`,
              )
              .limit(1);
            if (!hasChunks) {
              try {
                await embedPageForModel(
                  u.url,
                  existingPage.title,
                  existingPage.rawText,
                  contentHash,
                  null,
                  null,
                  rm,
                );
                anyIndexed = true;
              } catch (err) {
                log.error({ err, url: u.url, modelId: rm.model.id }, "backfill embedding failed");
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
      },
      "crawl finished",
    );

    // ---- 5. Linked-file discovery + orphan cleanup + enqueue ---------------
    const hadNewWork = outcome.okCount > 0;
    let filesEnqueued = 0;
    let filesOrphaned = 0;
    if (source.indexLinkedFiles && hadNewWork) {
      const discovered = Array.from(discoveredFiles.values());
      const discoveredUrls = new Set(discovered.map((f) => f.url));

      const existingFilePages = await db
        .select({ id: page.id, url: page.url })
        .from(page)
        .where(sql`${page.sourceCrawlSourceId} = ${source.id} AND ${page.mimeType} != 'text/html'`);
      for (const fp of existingFilePages) {
        if (!discoveredUrls.has(fp.url)) {
          await db.delete(page).where(eq(page.id, fp.id));
          filesOrphaned += 1;
        }
      }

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
    const wasCancelled = abortController.signal.aborted;

    if (wasCancelled) {
      await db
        .update(crawlRun)
        .set({
          status: "cancelled",
          finishedAt: new Date(),
          pagesCount: indexedCount,
          filesEnqueued,
          terminationReason: "cancelled",
        })
        .where(eq(crawlRun.id, run.id));
      await bumpNextRefreshAt(source.id, source.refreshIntervalMinutes);
      if (newSitemapHash) {
        await db
          .update(crawlSource)
          .set({ sitemapHash: newSitemapHash })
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
      const hasErrors = failedCount > 0 || indexingErrorCount > 0;
      await db
        .update(crawlRun)
        .set({
          status: "completed",
          finishedAt: new Date(),
          pagesCount: indexedCount,
          filesEnqueued,
          terminationReason: hasErrors ? "partial" : "ok",
        })
        .where(eq(crawlRun.id, run.id));
      await bumpNextRefreshAt(source.id, source.refreshIntervalMinutes);
      if (newSitemapHash) {
        await db
          .update(crawlSource)
          .set({ sitemapHash: newSitemapHash })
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
      .where(eq(crawlRun.id, run.id));
    await bumpNextRefreshAt(source.id, source.refreshIntervalMinutes);
    if (newSitemapHash) {
      await db
        .update(crawlSource)
        .set({ sitemapHash: newSitemapHash })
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

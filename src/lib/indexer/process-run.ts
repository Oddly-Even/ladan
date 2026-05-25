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
import { splitText } from "@/lib/indexer/chunking";
import { embedAll } from "@/lib/indexer/embedding";
import { persistPage } from "@/lib/indexer/persistence";
import { embeddingModelForCredential } from "@/lib/providers/ai-sdk-factory";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { rowToEmbeddingPricing } from "@/lib/usage/pricing";
import { recordLlmUsage } from "@/lib/usage/recorder";
import { withLlmSpan } from "@/lib/usage/with-llm-span";
import { recordAudit } from "@/lib/audit/recorder";
import { enqueueCrawlFileIngest, type CrawlFileJobData } from "@/lib/queue/file-ingest-queue";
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
};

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
  // Split the joins into separate checks so the error message points at the
  // actual broken link (rather than a generic "join returned nothing").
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

  // Phase 1 simplification: if a source belongs to multiple Collections,
  // we pick the first one. Phase 2+ may carry the embedding_model_id on
  // crawl_run itself.
  const [linkRow] = await db
    .select({
      model: embeddingModel,
      collectionId: collection.id,
      providerKind: providerCredential.kind,
    })
    .from(collectionSource)
    .innerJoin(collection, eq(collection.id, collectionSource.collectionId))
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .innerJoin(providerCredential, eq(providerCredential.id, embeddingModel.providerCredentialId))
    .where(eq(collectionSource.crawlSourceId, sourceRow.id))
    .limit(1);
  if (!linkRow) {
    throw new Error(
      `crawl_source ${sourceRow.id} is not linked to any Collection — register it via POST /api/collections/{slug}/sources instead of inserting directly`,
    );
  }

  const run = runRow;
  const source = sourceRow;
  const model = linkRow.model;
  const collectionId = linkRow.collectionId;
  const providerKind = linkRow.providerKind;

  // ---- 2. Mark running ---------------------------------------------------
  const startedAt = Date.now();
  await db
    .update(crawlRun)
    .set({ status: "running", startedAt: new Date() })
    .where(eq(crawlRun.id, run.id));

  await recordAudit({
    action: "crawl.run.start",
    actorKind: "worker",
    actorRef: "crawl-worker",
    targetType: "crawl_run",
    targetId: run.id,
    params: {
      crawlSourceId: source.id,
      collectionId,
      seedUrl: source.url,
      crawlType: source.crawlType,
      depth: source.depth,
    },
    result: "ok",
  });

  try {
    // ---- 3. Resolve embedding model -------------------------------------
    const embedder: EmbeddingModelV3 = deps.embeddingModelFactory
      ? await deps.embeddingModelFactory(model.providerCredentialId, model.modelName)
      : await defaultEmbedderFactory(model.providerCredentialId, model.modelName);

    // ---- 4. Crawl ---------------------------------------------------------
    const httpAuth = await resolveHttpAuth(source);
    // Build cache hints from existing page rows so the crawler can send
    // If-None-Match / If-Modified-Since on every URL it visits. `force: true`
    // skips this — caller wants a full re-download (e.g. debugging stale CDN).
    const cacheHints = deps.force ? undefined : await loadCacheHintsForSource(source.id);
    const crawler = deps.runCrawl ?? runCrawl;
    const outcome = await crawler({
      seedUrl: source.url,
      crawlType: source.crawlType,
      depth: source.depth,
      httpAuth,
      cacheHints,
    });

    log.info(
      {
        okCount: outcome.ok.length,
        unchangedCount: outcome.unchanged.length,
        failedCount: outcome.failed.length,
      },
      "crawl finished, persisting",
    );

    // ---- 5. Record Crawlee-side failures (one batch insert) ---------------
    // `onConflictDoNothing` on `(crawl_run_id, url)` — Crawlee occasionally
    // surfaces the same URL twice in one run (redirect to normalized form,
    // duplicate enqueue race, …). The PK collision would otherwise crash
    // the whole run; we'd rather keep the first observation.
    if (outcome.failed.length > 0) {
      await db
        .insert(crawlRunPage)
        .values(
          outcome.failed.map((f) => ({
            crawlRunId: run.id,
            url: f.url,
            status: f.status,
            httpStatus: f.httpStatus ?? null,
            errorMessage: f.errorMessage.slice(0, 4000),
          })),
        )
        .onConflictDoNothing({
          target: [crawlRunPage.crawlRunId, crawlRunPage.url],
        });
    }

    // ---- 6. Per-page indexing — write one crawl_run_page row per URL -----
    let indexedCount = 0;
    let unchangedCount = 0;
    let indexingErrorCount = 0;
    for (const p of outcome.ok) {
      try {
        const contentHash = createHash("sha256").update(p.rawText).digest();
        const rawChunks = await splitText(p.rawText, {
          chunkSize: model.chunkSize,
          chunkOverlap: model.chunkOverlap,
        });
        // Contextual chunking: prepend the page title (or hostname fallback)
        // to every chunk before embedding + persistence. The TokenTextSplitter
        // cuts purely on tokens, so a chunk that starts mid-section loses any
        // entity anchor that lives only in the page title — searches for
        // "Alnöbadet öppettider" then rank only the chunk that happens to
        // contain "Alnöbadet" in body text, missing weekday-listing chunks
        // that have just "### Fredag" as their leading heading. Stamping the
        // title into the embedding input + the stored chunk solves that for
        // every chunk uniformly. ~5% token overhead at chunkSize=512.
        const chunkHeader = `# ${chunkHeaderLabel(p.title, p.url)}\n\n`;
        const chunks = rawChunks.map((c) => chunkHeader + c);
        const embedResult = await withLlmSpan("crawl-embed", async () => {
          const r = await embedAll(chunks, embedder, model.passagePrefix, "crawl-embed", {
            crawlRunId: run.id,
            collectionId,
          });
          await recordLlmUsage({
            kind: "embed",
            provider: providerKind,
            modelKind: "embedding",
            modelId: model.id,
            modelName: model.modelName,
            pricing: rowToEmbeddingPricing(model),
            tokens: { inputTokens: r.inputTokens },
            latencyMs: r.latencyMs,
            attribution: {
              phase: "crawl-embed",
              crawlRunId: run.id,
              collectionId,
            },
          });
          return r;
        });
        const result = await persistPage({
          page: {
            url: p.url,
            title: p.title,
            rawText: p.rawText,
            contentHash,
            sourceCrawlSourceId: source.id,
            etag: p.etag,
            lastModified: p.lastModified,
          },
          chunks,
          embeddings: embedResult.embeddings,
          embeddingModelId: model.id,
          dim: model.dim,
          force: deps.force,
        });
        await db
          .insert(crawlRunPage)
          .values({
            crawlRunId: run.id,
            url: p.url,
            status: result.contentChanged ? "indexed" : "unchanged",
            pageId: result.pageId,
          })
          .onConflictDoNothing({
            target: [crawlRunPage.crawlRunId, crawlRunPage.url],
          });
        if (result.contentChanged) indexedCount += 1;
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
    }

    // ---- 6b. 304-unchanged URLs: bump fetched_at, log a crawl_run_page row,
    //          and skip chunk/embed entirely (the win of conditional GET).
    for (const u of outcome.unchanged) {
      await db.update(page).set({ fetchedAt: new Date() }).where(eq(page.url, u.url));
      const [existingPage] = await db
        .select({ id: page.id })
        .from(page)
        .where(eq(page.url, u.url))
        .limit(1);
      await db
        .insert(crawlRunPage)
        .values({
          crawlRunId: run.id,
          url: u.url,
          status: "unchanged",
          pageId: existingPage?.id ?? null,
        })
        .onConflictDoNothing({
          target: [crawlRunPage.crawlRunId, crawlRunPage.url],
        });
      unchangedCount += 1;
    }

    // ---- 7. Linked-file discovery + orphan cleanup + enqueue ---------------
    let filesEnqueued = 0;
    let filesOrphaned = 0;
    if (source.indexLinkedFiles) {
      const discovered = collectFileLinks(outcome.ok);
      const discoveredUrls = new Set(discovered.map((f) => f.url));

      // Delete file-pages for this source that are no longer linked.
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
        try {
          const jobData: CrawlFileJobData = {
            fileUrl: file.url,
            mimeType: file.mimeType,
            anchorText: file.anchorText,
            crawlSourceId: source.id,
            crawlRunId: run.id,
            embeddingModelId: model.id,
            providerCredentialId: model.providerCredentialId,
            providerKind,
            modelName: model.modelName,
            dim: model.dim,
            chunkSize: model.chunkSize,
            chunkOverlap: model.chunkOverlap,
            passagePrefix: model.passagePrefix,
            linkedFromUrl: file.linkedFromUrl,
            linkedFromTitle: file.linkedFromTitle,
          };
          await enqueueCrawlFileIngest(jobData);
          filesEnqueued += 1;
        } catch (err) {
          log.error({ err, fileUrl: file.url }, "failed to enqueue crawl-file job");
        }
      }

      if (filesEnqueued > 0 || filesOrphaned > 0) {
        log.info({ filesEnqueued, filesOrphaned }, "linked-file processing");
      }
    }

    // ---- 8. Finalize ----------------------------------------------------
    const cleanRun = outcome.failed.length === 0 && indexingErrorCount === 0;
    await db
      .update(crawlRun)
      .set({
        status: "completed",
        finishedAt: new Date(),
        pagesCount: indexedCount,
        terminationReason: cleanRun ? "ok" : "partial",
      })
      .where(eq(crawlRun.id, run.id));
    await bumpNextRefreshAt(source.id, source.refreshIntervalMinutes);

    log.info(
      {
        indexedCount,
        unchangedCount,
        indexingErrorCount,
        fetchFailedCount: outcome.failed.length,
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
        fetchFailedCount: outcome.failed.length,
        filesEnqueued,
        filesOrphaned,
      },
      result: "ok",
      latencyMs: Date.now() - startedAt,
    });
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
    // Bump next_refresh_at on failure too, so a permanently broken source
    // can't be re-enqueued every sweep tick. 24h backoff is the floor.
    await bumpNextRefreshAt(source.id, source.refreshIntervalMinutes);
    await recordAudit({
      action: "crawl.run.finish",
      actorKind: "worker",
      actorRef: "crawl-worker",
      targetType: "crawl_run",
      targetId: run.id,
      params: { crawlSourceId: source.id, collectionId },
      result: "error",
      errorMessage: message.slice(0, 1000),
      latencyMs: Date.now() - startedAt,
    });
    throw err;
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

function collectFileLinks(
  pages: import("@/lib/crawler/crawl-runner").CrawlPage[],
): DiscoveredFile[] {
  const seen = new Map<string, DiscoveredFile>();
  for (const p of pages) {
    for (const link of p.fileLinks) {
      if (!seen.has(link.url)) {
        seen.set(link.url, {
          ...link,
          linkedFromUrl: p.url,
          linkedFromTitle: p.title,
        });
      }
    }
  }
  return Array.from(seen.values());
}

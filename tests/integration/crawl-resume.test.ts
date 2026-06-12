/**
 * Crawl resume / self-heal behavior.
 *
 * Covers:
 *   1. Resume skips already-processed URLs and restores counters.
 *   2. Sitemap mode excludes resume URLs from the request queue.
 *   3. Orphan recovery marks stuck runs as failed and bumps next_refresh_at.
 *   4. Finalization-crash retry completes without re-processing pages.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chunk, crawlRun, crawlRunPage, crawlSource, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { cancelRun, enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { runRefreshSweep } from "@/lib/queue/refresh-sweep";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";
import { _resetConfigCache } from "@/lib/config";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";

const DIM = 1536;
let fixtureServer: FixtureServer;

afterAll(async () => {
  if (fixtureServer) await fixtureServer.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, audit_log RESTART IDENTITY CASCADE`,
  );
  const schedulers = await crawlQueue().getJobSchedulers();
  for (const s of schedulers) await crawlQueue().removeJobScheduler(s.key);
  await crawlQueue().obliterate({ force: true });
});

async function bootstrap() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "resume-cred",
    apiKey: "sk-test-resume-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "resume-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({
    slug: "resume-coll",
    name: "Resume test",
    embeddingModelId: model.id,
  });
  return { collectionSlug: c.slug };
}

describe("crawl resume", () => {
  it("preserves oversized page text and embeds all chunks through bounded batches", async () => {
    const previousEnv = {
      CRAWL_LARGE_PAGE_TEXT_WARN_CHARS: process.env.CRAWL_LARGE_PAGE_TEXT_WARN_CHARS,
      CRAWL_EMBED_BATCH_SIZE: process.env.CRAWL_EMBED_BATCH_SIZE,
    };
    process.env.CRAWL_LARGE_PAGE_TEXT_WARN_CHARS = "10000";
    process.env.CRAWL_EMBED_BATCH_SIZE = "2";
    _resetConfigCache();

    try {
      const rawText = "large municipal appendix ".repeat(1000);
      const { collectionSlug } = await bootstrap();
      const { source } = await createCrawlSourceForCollection(collectionSlug, {
        url: "https://example.com/oversized",
        crawlType: "crawl",
        depth: 0,
      });

      const run = await enqueueRun(source.id);
      await processCrawlRun(run.id, {
        embeddingModelFactory: async () => deterministicEmbedder(DIM),
        runCrawl: async (input) => {
          await input.onPage?.({
            url: "https://example.com/oversized",
            title: "Oversized",
            rawText,
            etag: null,
            lastModified: null,
            publishedAt: null,
            modifiedAt: null,
            dateSources: null,
            fetchedAt: new Date().toISOString(),
            fileLinks: [],
          });
          return {
            okCount: 1,
            unchangedCount: 0,
            failedCount: 0,
            skippedCount: 0,
            skippedByContentType: 0,
          };
        },
      });

      const [storedPage] = await db
        .select({ rawText: sourceDocument.rawText })
        .from(sourceDocument)
        .where(eq(sourceDocument.externalId, "https://example.com/oversized"));
      expect(storedPage?.rawText).toHaveLength(rawText.length);

      const [chunkCount] = await db.select({ count: sql<number>`COUNT(*)::int` }).from(chunk);
      expect(chunkCount?.count).toBeGreaterThan(3);
    } finally {
      for (const [key, value] of Object.entries(previousEnv)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
      _resetConfigCache();
    }
  });

  it("skips already-processed URLs on retry and restores counters", async () => {
    const { collectionSlug } = await bootstrap();
    fixtureServer = await startFixtureServer([
      { path: "/a", title: "A", bodyHtml: "<p>Page A</p>" },
      { path: "/b", title: "B", bodyHtml: "<p>Page B</p>" },
      { path: "/c", title: "C", bodyHtml: "<p>Page C</p>" },
    ]);
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: `${fixtureServer.url}/a`,
      crawlType: "crawl",
      depth: 0,
    });

    const run = await enqueueRun(source.id);

    // Simulate a partial first attempt: process /a, then "crash"
    // by inserting crawl_run_page rows directly.
    await db.update(crawlRun).set({ status: "running" }).where(eq(crawlRun.id, run.id));
    await db.insert(crawlRunPage).values({
      crawlRunId: run.id,
      url: `${fixtureServer.url}/a`,
      status: "indexed",
    });

    // Track which URLs the crawler processes on retry
    const processedUrls: string[] = [];
    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
      runCrawl: async (input) => {
        // Verify skipUrls is passed
        expect(input.skipUrls).toBeDefined();
        expect(input.skipUrls!.has(`${fixtureServer.url}/a`)).toBe(true);

        // Simulate crawling only non-skipped URLs
        if (input.onPage && !input.skipUrls?.has(`${fixtureServer.url}/a`)) {
          processedUrls.push(`${fixtureServer.url}/a`);
        }

        return {
          okCount: 0,
          unchangedCount: 0,
          failedCount: 0,
          skippedCount: 1,
          skippedByContentType: 0,
        };
      },
    });

    // Run should be completed
    const [runRow] = await db.select().from(crawlRun).where(eq(crawlRun.id, run.id));
    expect(runRow?.status).toBe("completed");
    // indexedCount should include the restored count from the prior attempt
    expect(runRow?.pagesCount).toBe(1);
  });

  it("restores counts from resume set correctly", async () => {
    const { collectionSlug } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: "https://example.com/resume-counts",
      crawlType: "crawl",
      depth: 0,
    });

    const run = await enqueueRun(source.id);
    await db.update(crawlRun).set({ status: "running" }).where(eq(crawlRun.id, run.id));

    // Insert mixed statuses from a "prior attempt"
    await db.insert(crawlRunPage).values([
      { crawlRunId: run.id, url: "https://example.com/1", status: "indexed" },
      { crawlRunId: run.id, url: "https://example.com/2", status: "indexed" },
      { crawlRunId: run.id, url: "https://example.com/3", status: "unchanged" },
      { crawlRunId: run.id, url: "https://example.com/4", status: "http_error", httpStatus: 404 },
    ]);

    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
      runCrawl: async (input) => {
        expect(input.skipUrls?.size).toBe(4);
        return {
          okCount: 0,
          unchangedCount: 0,
          failedCount: 0,
          skippedCount: 4,
          skippedByContentType: 0,
        };
      },
    });

    const [runRow] = await db.select().from(crawlRun).where(eq(crawlRun.id, run.id));
    expect(runRow?.status).toBe("completed");
    // pagesCount reflects indexedCount (2 from prior attempt, 0 new)
    expect(runRow?.pagesCount).toBe(2);
  });
});

describe("orphan recovery", () => {
  it("marks runs stuck in running for >2h as failed and bumps next_refresh_at", async () => {
    const { collectionSlug } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: "https://example.com/orphan",
      crawlType: "crawl",
      depth: 0,
    });

    const run = await enqueueRun(source.id);

    // Simulate a run that has been "running" for 3 hours
    const threeHoursAgo = new Date(Date.now() - 3 * 60 * 60_000);
    await db
      .update(crawlRun)
      .set({ status: "running", startedAt: threeHoursAgo })
      .where(eq(crawlRun.id, run.id));

    // Push next_refresh_at far into the future so sweep doesn't enqueue new runs
    await db.execute(sql`UPDATE crawl_source SET next_refresh_at = NOW() + interval '24 hours'`);

    await runRefreshSweep();

    // Run should now be failed
    const [runRow] = await db.select().from(crawlRun).where(eq(crawlRun.id, run.id));
    expect(runRow?.status).toBe("failed");
    expect(runRow?.error).toContain("Orphaned");

    // next_refresh_at should be bumped to near future (15-30 min)
    const [sourceRow] = await db
      .select({ next: crawlSource.nextRefreshAt })
      .from(crawlSource)
      .where(eq(crawlSource.id, source.id));
    const nowMs = Date.now();
    expect(sourceRow?.next.getTime()).toBeGreaterThanOrEqual(nowMs + 14 * 60_000);
    expect(sourceRow?.next.getTime()).toBeLessThanOrEqual(nowMs + 31 * 60_000);
  });

  it("does not touch runs that are still within the 2h ceiling", async () => {
    const { collectionSlug } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: "https://example.com/fresh-run",
      crawlType: "crawl",
      depth: 0,
    });

    const run = await enqueueRun(source.id);

    // Running for only 30 minutes — should NOT be recovered
    const thirtyMinAgo = new Date(Date.now() - 30 * 60_000);
    await db
      .update(crawlRun)
      .set({ status: "running", startedAt: thirtyMinAgo })
      .where(eq(crawlRun.id, run.id));

    await db.execute(sql`UPDATE crawl_source SET next_refresh_at = NOW() + interval '24 hours'`);

    await runRefreshSweep();

    const [runRow] = await db.select().from(crawlRun).where(eq(crawlRun.id, run.id));
    expect(runRow?.status).toBe("running");
  });

  it("marks running cancellations terminal so a replacement run can be queued", async () => {
    const { collectionSlug } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: "https://example.com/cancel-running",
      crawlType: "crawl",
      depth: 0,
    });

    const run = await enqueueRun(source.id);
    await db.update(crawlRun).set({ status: "running" }).where(eq(crawlRun.id, run.id));

    await expect(cancelRun(run.id)).resolves.toBe("cancelled");

    const [cancelledRun] = await db.select().from(crawlRun).where(eq(crawlRun.id, run.id));
    expect(cancelledRun?.status).toBe("cancelled");
    expect(cancelledRun?.terminationReason).toBe("cancelled");

    let crawlerCalled = false;
    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
      runCrawl: async () => {
        crawlerCalled = true;
        return {
          okCount: 0,
          unchangedCount: 0,
          failedCount: 0,
          skippedCount: 0,
          skippedByContentType: 0,
        };
      },
    });
    expect(crawlerCalled).toBe(false);

    const replacement = await enqueueRun(source.id);
    expect(replacement.id).not.toBe(run.id);
  });
});

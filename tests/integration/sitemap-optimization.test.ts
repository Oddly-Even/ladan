/**
 * Sitemap refresh optimizations:
 *   1. Hash-based short-circuit — skips entire crawl when sitemap is unchanged.
 *   2. lastmod filtering — only fetches URLs whose lastmod > page.fetchedAt.
 *   3. force: true bypasses both optimizations.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { crawlRun, crawlSource, dataSource, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { runPageCountsByStatus } from "@/lib/sources/crawl-runs";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";

const DIM = 1536;
let server: FixtureServer;

/** The runner input carries `{url, lastmod}` entries; these tests only assert on the URLs. */
function sitemapUrlsOf(input: { sitemapUrls?: (string | { url: string })[] }): string[] {
  return (input.sitemapUrls ?? []).map((e) => (typeof e === "string" ? e : e.url));
}

afterAll(async () => {
  if (server) await server.close();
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

async function bootstrap(serverUrl: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "sm-cred",
    apiKey: "sk-test-sm-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "sm-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({
    slug: "sm-coll",
    name: "Sitemap test",
    embeddingModelId: model.id,
  });
  const { source } = await createCrawlSourceForCollection(c.slug, {
    url: serverUrl,
    crawlType: "sitemap",
    depth: 0,
  });
  return { source, collectionSlug: c.slug };
}

const deps = () => ({
  embeddingModelFactory: async () => deterministicEmbedder(DIM),
});

describe("sitemap hash short-circuit", () => {
  it("stores sitemap state after first crawl", async () => {
    server = await startFixtureServer(
      [
        { path: "/a", title: "A", bodyHtml: "<p>A</p>" },
        { path: "/b", title: "B", bodyHtml: "<p>B</p>" },
      ],
      { advertiseSitemap: true },
    );
    const { source } = await bootstrap(server.url);
    const run = await enqueueRun(source.id);

    await processCrawlRun(run.id, deps());

    const [sourceRow] = await db
      .select({ sitemapState: crawlSource.sitemapState })
      .from(crawlSource)
      .where(eq(crawlSource.id, source.id));
    expect(sourceRow?.sitemapState).toBeTruthy();
    expect(typeof sourceRow?.sitemapState?.hash).toBe("string");
    expect(sourceRow?.sitemapState?.urlCount).toBeGreaterThan(0);
    expect(sourceRow?.sitemapState?.lastError).toBeNull();

    const [runRow] = await db.select().from(crawlRun).where(eq(crawlRun.id, run.id));
    expect(runRow?.status).toBe("completed");
    expect(runRow?.terminationReason).not.toBe("sitemap_unchanged");
  });

  it("short-circuits when sitemap is unchanged on second run", async () => {
    const oldDate = new Date(Date.now() - 7 * 24 * 60 * 60_000).toISOString();
    server = await startFixtureServer(
      [
        { path: "/a", title: "A", bodyHtml: "<p>A</p>" },
        { path: "/b", title: "B", bodyHtml: "<p>B</p>" },
      ],
      {
        advertiseSitemap: true,
        sitemapEntries: [
          { path: "/a", lastmod: oldDate },
          { path: "/b", lastmod: oldDate },
        ],
      },
    );
    const { source } = await bootstrap(server.url);

    // First run — indexes everything
    const run1 = await enqueueRun(source.id);
    await processCrawlRun(run1.id, deps());

    const counts1 = await runPageCountsByStatus(run1.id);
    expect(counts1.indexed).toBe(2);

    // Second run — sitemap unchanged → short-circuit
    const run2 = await enqueueRun(source.id);
    const start = Date.now();
    await processCrawlRun(run2.id, deps());
    const elapsed = Date.now() - start;

    const [runRow2] = await db.select().from(crawlRun).where(eq(crawlRun.id, run2.id));
    expect(runRow2?.status).toBe("completed");
    // Whole-index hash matches across runs → terminationReason is the
    // dedicated `sitemap_unchanged` marker (not the generic "ok"), so
    // operators can tell at a glance that the run was a no-op skip.
    expect(runRow2?.terminationReason).toBe("sitemap_unchanged");
    expect(runRow2?.pagesCount).toBe(0);

    const counts2 = await runPageCountsByStatus(run2.id);
    expect(counts2.unchanged).toBe(2);
    expect(counts2.indexed).toBe(0);

    // Should be fast — no HTTP requests to individual pages
    expect(elapsed).toBeLessThan(5000);
  });

  it("rebuilds documents when sitemap state exists but source documents are missing", async () => {
    const oldDate = new Date(Date.now() - 7 * 24 * 60 * 60_000).toISOString();
    server = await startFixtureServer(
      [
        { path: "/a", title: "A", bodyHtml: "<p>A</p>" },
        { path: "/b", title: "B", bodyHtml: "<p>B</p>" },
      ],
      {
        advertiseSitemap: true,
        sitemapEntries: [
          { path: "/a", lastmod: oldDate },
          { path: "/b", lastmod: oldDate },
        ],
      },
    );
    const { source } = await bootstrap(server.url);

    const run1 = await enqueueRun(source.id);
    await processCrawlRun(run1.id, deps());
    await db.delete(sourceDocument);

    const run2 = await enqueueRun(source.id);
    await processCrawlRun(run2.id, deps());

    const [runRow2] = await db.select().from(crawlRun).where(eq(crawlRun.id, run2.id));
    expect(runRow2?.status).toBe("completed");
    expect(runRow2?.terminationReason).not.toBe("sitemap_unchanged");

    const counts2 = await runPageCountsByStatus(run2.id);
    expect(counts2.indexed).toBe(2);

    const [docCountRow] = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(sourceDocument);
    expect(Number(docCountRow?.count ?? 0)).toBe(2);
  });

  it("does not trust URL-only unchanged sitemaps as freshness proof", async () => {
    server = await startFixtureServer(
      [{ path: "/a", title: "A", bodyHtml: "<p>A version 1</p>" }],
      { advertiseSitemap: true, sitemapPaths: ["/a"] },
    );
    const { source } = await bootstrap(server.url);

    const run1 = await enqueueRun(source.id);
    await processCrawlRun(run1.id, deps());

    server.setFixtures([{ path: "/a", title: "A", bodyHtml: "<p>A version 2</p>" }]);

    const run2 = await enqueueRun(source.id);
    const fetchedUrls: string[] = [];
    await processCrawlRun(run2.id, {
      ...deps(),
      runCrawl: async (input) => {
        fetchedUrls.push(...sitemapUrlsOf(input));
        for (const url of sitemapUrlsOf(input)) {
          await input.onPage?.({
            url,
            title: "A",
            rawText: "A version 2",
            etag: null,
            lastModified: null,
            publishedAt: null,
            modifiedAt: null,
            dateSources: null,
            fetchedAt: new Date().toISOString(),
            fileLinks: [],
          });
        }
        return {
          okCount: input.sitemapUrls?.length ?? 0,
          unchangedCount: 0,
          failedCount: 0,
          skippedCount: 0,
          skippedByContentType: 0,
        };
      },
    });

    expect(fetchedUrls).toHaveLength(1);
    expect(fetchedUrls[0]).toContain("/a");
  });

  it("does not short-circuit with force: true", async () => {
    server = await startFixtureServer([{ path: "/a", title: "A", bodyHtml: "<p>A</p>" }], {
      advertiseSitemap: true,
    });
    const { source } = await bootstrap(server.url);

    const run1 = await enqueueRun(source.id);
    await processCrawlRun(run1.id, deps());

    const run2 = await enqueueRun(source.id, { force: true });
    await processCrawlRun(run2.id, { ...deps(), force: true });

    const [runRow2] = await db.select().from(crawlRun).where(eq(crawlRun.id, run2.id));
    expect(runRow2?.terminationReason).not.toBe("sitemap_unchanged");
  });
});

describe("sitemap lastmod filtering", () => {
  it("only fetches URLs with newer lastmod", async () => {
    const now = new Date();
    const oldDate = new Date(now.getTime() - 7 * 24 * 60 * 60_000).toISOString();

    server = await startFixtureServer(
      [
        { path: "/a", title: "A", bodyHtml: "<p>A</p>" },
        { path: "/b", title: "B", bodyHtml: "<p>B</p>" },
        { path: "/c", title: "C", bodyHtml: "<p>C</p>" },
      ],
      {
        advertiseSitemap: true,
        sitemapEntries: [
          { path: "/a", lastmod: oldDate },
          { path: "/b", lastmod: oldDate },
          { path: "/c", lastmod: oldDate },
        ],
      },
    );
    const { source } = await bootstrap(server.url);

    // First run — indexes all 3 pages
    const run1 = await enqueueRun(source.id);
    await processCrawlRun(run1.id, deps());
    const counts1 = await runPageCountsByStatus(run1.id);
    expect(counts1.indexed).toBe(3);

    // Update sitemap: only /b has a new lastmod, /c has new content
    const newDate = new Date(now.getTime() + 60_000).toISOString();
    server.setSitemapEntries([
      { path: "/a", lastmod: oldDate },
      { path: "/b", lastmod: newDate },
      { path: "/c", lastmod: oldDate },
    ]);
    server.setFixtures([
      { path: "/a", title: "A", bodyHtml: "<p>A</p>" },
      { path: "/b", title: "B updated", bodyHtml: "<p>B updated</p>" },
      { path: "/c", title: "C", bodyHtml: "<p>C</p>" },
    ]);

    // Second run — sitemap hash changed (lastmod on /b differs),
    // but only /b should be fetched (the others have old lastmod)
    const run2 = await enqueueRun(source.id);

    const fetchedUrls: string[] = [];
    const fetchedEntries: (string | { url: string; lastmod?: string | null })[] = [];
    await processCrawlRun(run2.id, {
      ...deps(),
      runCrawl: async (input) => {
        // Capture which URLs were passed to the crawler
        fetchedUrls.push(...sitemapUrlsOf(input));
        fetchedEntries.push(...(input.sitemapUrls ?? []));
        // Simulate the crawl for the filtered URLs
        for (const url of sitemapUrlsOf(input)) {
          await input.onPage?.({
            url,
            title: "B updated",
            rawText: "B updated",
            etag: null,
            lastModified: null,
            publishedAt: null,
            modifiedAt: null,
            dateSources: null,
            fetchedAt: new Date().toISOString(),
            fileLinks: [],
          });
        }
        return {
          okCount: input.sitemapUrls?.length ?? 0,
          unchangedCount: 0,
          failedCount: 0,
          skippedCount: 0,
          skippedByContentType: 0,
        };
      },
    });

    // Only /b should have been passed to the crawler
    expect(fetchedUrls).toHaveLength(1);
    expect(fetchedUrls[0]).toContain("/b");
    // The entry carries the sitemap's <lastmod> so the runner can feed it
    // into the page's normalized modified_at.
    expect(fetchedEntries[0]).toMatchObject({ lastmod: newDate });
  });

  it("fetches URLs without lastmod (conservative)", async () => {
    server = await startFixtureServer(
      [
        { path: "/a", title: "A", bodyHtml: "<p>A</p>" },
        { path: "/b", title: "B", bodyHtml: "<p>B</p>" },
      ],
      {
        advertiseSitemap: true,
        sitemapEntries: [
          { path: "/a", lastmod: new Date().toISOString() },
          { path: "/b" }, // no lastmod
        ],
      },
    );
    const { source } = await bootstrap(server.url);

    // First run
    const run1 = await enqueueRun(source.id);
    await processCrawlRun(run1.id, deps());

    // Change sitemap slightly so hash differs but keep /b without lastmod
    server.setSitemapEntries([
      { path: "/a", lastmod: new Date(Date.now() - 86400_000).toISOString() },
      { path: "/b" },
    ]);

    const run2 = await enqueueRun(source.id);
    const fetchedUrls: string[] = [];
    await processCrawlRun(run2.id, {
      ...deps(),
      runCrawl: async (input) => {
        fetchedUrls.push(...sitemapUrlsOf(input));
        return {
          okCount: 0,
          unchangedCount: 0,
          failedCount: 0,
          skippedCount: 0,
          skippedByContentType: 0,
        };
      },
    });

    // /b has no lastmod → must be fetched conservatively
    expect(fetchedUrls.some((u) => u.includes("/b"))).toBe(true);
  });
});

describe("sitemap deindexing", () => {
  it("removes missing sitemap pages from the source but keeps overlapping source memberships", async () => {
    const lastmod = new Date(Date.now() - 60_000).toISOString();
    server = await startFixtureServer(
      [
        { path: "/shared", title: "Shared", bodyHtml: "<p>Shared page</p>" },
        { path: "/only-root", title: "Root only", bodyHtml: "<p>Root only</p>" },
      ],
      {
        advertiseSitemap: true,
        sitemapEntries: [
          { path: "/shared", lastmod },
          { path: "/only-root", lastmod },
        ],
      },
    );
    const { source: sitemapSource, collectionSlug } = await bootstrap(server.url);
    const { source: directSource } = await createCrawlSourceForCollection(collectionSlug, {
      url: `${server.url}/shared`,
      crawlType: "crawl",
      depth: 0,
    });

    const run1 = await enqueueRun(sitemapSource.id);
    await processCrawlRun(run1.id, deps());
    const run2 = await enqueueRun(directSource.id);
    await processCrawlRun(run2.id, deps());

    server.setSitemapEntries([{ path: "/only-root", lastmod }]);

    const run3 = await enqueueRun(sitemapSource.id);
    await processCrawlRun(run3.id, deps());

    const rows = await db
      .select({ sourceId: dataSource.crawlSourceId, url: sourceDocument.externalId })
      .from(sourceDocument)
      .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
      .where(eq(sourceDocument.externalId, `${server.url}/shared`));
    expect(rows.map((m) => m.sourceId).sort()).toEqual([directSource.id].sort());
  });

  it("prunes pages removed from sitemap even when fetch errors occur", async () => {
    const lastmod = new Date(Date.now() - 60_000).toISOString();
    server = await startFixtureServer(
      [
        { path: "/a", title: "A", bodyHtml: "<p>A</p>" },
        { path: "/b", title: "B", bodyHtml: "<p>B</p>" },
      ],
      {
        advertiseSitemap: true,
        sitemapEntries: [
          { path: "/a", lastmod },
          { path: "/b", lastmod },
        ],
      },
    );
    const { source } = await bootstrap(server.url);
    const run1 = await enqueueRun(source.id);
    await processCrawlRun(run1.id, deps());

    server.setSitemapEntries([{ path: "/a", lastmod }]);

    const run2 = await enqueueRun(source.id);
    await processCrawlRun(run2.id, {
      ...deps(),
      runCrawl: async (input) => {
        await input.onFailed?.({
          url: `${server.url}/a`,
          status: "fetch_error",
          errorMessage: "simulated network failure",
        });
        return {
          okCount: 0,
          unchangedCount: 0,
          failedCount: 1,
          skippedCount: 0,
          skippedByContentType: 0,
        };
      },
    });

    const rows = await db
      .select({ url: sourceDocument.externalId })
      .from(sourceDocument)
      .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
      .where(eq(dataSource.crawlSourceId, source.id));
    expect(rows.map((r) => r.url).sort()).toEqual([`${server.url}/a`]);
  });
});

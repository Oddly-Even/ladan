/**
 * Sitemap-URL persistence + sub-scope coverage count.
 *
 * A sitemap crawl stores its in-scope URLs (`sitemap_url`) so the add-source
 * dialog can answer "how many sitemap URLs fall under this prefix?" with an
 * instant indexed count instead of re-fetching the whole site sitemap.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { sitemapUrl } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { countSitemapUrlsUnderPrefix } from "@/lib/sources/sitemap-urls";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";

const DIM = 1536;
let server: FixtureServer;

afterAll(async () => {
  if (server) await server.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, collection_source, data_source, source_document, chunk, sitemap_url, audit_log RESTART IDENTITY CASCADE`,
  );
  const schedulers = await crawlQueue().getJobSchedulers();
  for (const s of schedulers) await crawlQueue().removeJobScheduler(s.key);
  await crawlQueue().obliterate({ force: true });
});

describe("sitemap_url persistence + coverage count", () => {
  it("persists in-scope sitemap URLs and counts them under a prefix", async () => {
    server = await startFixtureServer(
      [
        { path: "/section/a", title: "A", bodyHtml: "<p>A</p>" },
        { path: "/section/b", title: "B", bodyHtml: "<p>B</p>" },
        { path: "/other/c", title: "C", bodyHtml: "<p>C</p>" },
      ],
      { advertiseSitemap: true },
    );
    const cred = await createProviderCredential({
      kind: "openai",
      label: "cov-cred",
      apiKey: "sk-test-cov-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "cov-model",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    const c = await createCollection({ slug: "cov-coll", name: "Cov", embeddingModelId: model.id });
    const { source } = await createCrawlSourceForCollection(c.slug, {
      url: server.url,
      crawlType: "sitemap",
      depth: 0,
    });

    // Nothing stored until the source has crawled — coverage is "unknown".
    const before = await countSitemapUrlsUnderPrefix(source.id, `${server.url}/section`);
    expect(before.total).toBe(0);

    const run = await enqueueRun(source.id);
    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });

    const rows = await db
      .select({ url: sitemapUrl.url })
      .from(sitemapUrl)
      .where(eq(sitemapUrl.crawlSourceId, source.id));
    expect(rows.map((r) => r.url).sort()).toEqual([
      `${server.url}/other/c`,
      `${server.url}/section/a`,
      `${server.url}/section/b`,
    ]);

    // Counts: prefix matches descendants (and an exact match), not siblings.
    expect(await countSitemapUrlsUnderPrefix(source.id, `${server.url}/section`)).toEqual({
      total: 3,
      underPrefix: 2,
    });
    expect((await countSitemapUrlsUnderPrefix(source.id, `${server.url}/other`)).underPrefix).toBe(
      1,
    );
    // Stored, but nothing under this prefix → underPrefix 0 (distinct from "unknown").
    expect(await countSitemapUrlsUnderPrefix(source.id, `${server.url}/nope`)).toEqual({
      total: 3,
      underPrefix: 0,
    });
  });

  it("refreshes the stored set when the sitemap changes", async () => {
    server = await startFixtureServer(
      [
        { path: "/section/a", title: "A", bodyHtml: "<p>A</p>" },
        { path: "/section/b", title: "B", bodyHtml: "<p>B</p>" },
      ],
      { advertiseSitemap: true },
    );
    const cred = await createProviderCredential({
      kind: "openai",
      label: "cov2-cred",
      apiKey: "sk-test-cov2-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "cov2-model",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    const c = await createCollection({
      slug: "cov2-coll",
      name: "Cov2",
      embeddingModelId: model.id,
    });
    const { source } = await createCrawlSourceForCollection(c.slug, {
      url: server.url,
      crawlType: "sitemap",
      depth: 0,
    });

    await processCrawlRun((await enqueueRun(source.id)).id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });
    expect(
      (await countSitemapUrlsUnderPrefix(source.id, `${server.url}/section`)).underPrefix,
    ).toBe(2);

    // The site drops /section/b and adds /section/c (sitemap derives from fixtures).
    server.setFixtures([
      { path: "/section/a", title: "A", bodyHtml: "<p>A</p>" },
      { path: "/section/c", title: "C", bodyHtml: "<p>C</p>" },
    ]);
    await processCrawlRun((await enqueueRun(source.id)).id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });

    const rows = await db
      .select({ url: sitemapUrl.url })
      .from(sitemapUrl)
      .where(eq(sitemapUrl.crawlSourceId, source.id));
    expect(rows.map((r) => r.url).sort()).toEqual([
      `${server.url}/section/a`,
      `${server.url}/section/c`,
    ]);
  });
});

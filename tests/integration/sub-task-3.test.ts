/**
 * Sub-task 3 acceptance: end-to-end crawl → chunk → embed → persist pipeline.
 *
 * "Done when" (from the plan):
 *   1. POST source + run → status=completed, pagesCount >= 1
 *   2. rows exist in `chunk` AND `chunk_embedding_{dim}`
 *   3. New CrawlSource has `next_refresh_at` set in the future so the
 *      deployment-wide sweep picks it up on the next tick.
 */
import { sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow as enqueueRun, loadRun } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { derivedTableName } from "@/lib/db/chunk-embedding-tables";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";
import { reconcileCollection } from "../helpers/reconcile";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";

const DIM = 1536;
let fixtureServer: FixtureServer;

beforeAll(async () => {
  fixtureServer = await startFixtureServer([
    {
      path: "/sundsvall-public",
      title: "Sundsvalls kommun — öppettider",
      bodyHtml:
        "<p>Stadshuset har öppet måndag till fredag, klockan 08:00 till 17:00. Lördagar och söndagar är stadshuset stängt.</p>" +
        "<p>Telefonväxeln nås på 060-19 10 00 under kontorstid.</p>",
    },
  ]);
});

afterAll(async () => {
  await fixtureServer.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  // CASCADE follows the chunk_embedding_{dim} FK on chunk(id) so we don't
  // need to truncate those tables explicitly — and skipping that branch
  // means the test file works in isolation (when no embedding-model has
  // yet been registered and chunk_embedding_{dim} doesn't exist).
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
  // Redis state survives DB truncate — drop any stale schedulers from prior tests.
  const schedulers = await crawlQueue().getJobSchedulers();
  for (const s of schedulers) {
    await crawlQueue().removeJobScheduler(s.key);
  }
});

async function bootstrap(): Promise<{
  collectionSlug: string;
  collectionId: string;
  embeddingModelId: string;
}> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Test",
    apiKey: "sk-test-deadbeef-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "Test embeddings",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({
    slug: "sundsvall-public-test",
    name: "Sundsvall public (test)",
    embeddingModelId: model.id,
  });
  return { collectionSlug: c.slug, collectionId: c.id, embeddingModelId: model.id };
}

describe("sub-task 3: crawl ingestion pipeline", () => {
  it("crawls one URL → chunks → embeds → persists page + chunk + Tier-1 cache, then reconciles into a derived table", async () => {
    const { collectionSlug, collectionId } = await bootstrap();

    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: `${fixtureServer.url}/sundsvall-public`,
      crawlType: "crawl",
      depth: 0,
    });

    const run = await enqueueRun(source.id);
    expect(run.status).toBe("queued");

    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });

    const completed = await loadRun(run.id);
    expect(completed?.status).toBe("completed");
    expect(completed?.pagesCount).toBeGreaterThanOrEqual(1);

    const pageRows = await db.execute(
      sql`SELECT id, external_id AS url, title, kind AS type FROM source_document`,
    );
    expect(pageRows.length).toBe(1);
    expect((pageRows[0] as { url: string }).url).toBe(`${fixtureServer.url}/sundsvall-public`);
    expect((pageRows[0] as { type: string }).type).toBe("web_page");

    const chunkRows = await db.execute(sql`SELECT id, chunk_no FROM chunk ORDER BY chunk_no`);
    expect(chunkRows.length).toBeGreaterThan(0);

    // Crawl populates the Tier-1 cache (one row per distinct chunk string).
    const cacheRows = await db.execute(sql`SELECT content_hash FROM embedding_cache`);
    expect(cacheRows.length).toBe(chunkRows.length);

    // Reconcile copies vectors into the per-(collection,type) derived table.
    await reconcileCollection(collectionId);
    const seqRows = (await db.execute(
      sql`SELECT seq::int AS seq FROM embedding_model LIMIT 1`,
    )) as unknown as { seq: number }[];
    const seq = seqRows[0]!.seq;
    const table = derivedTableName({ collectionId, modelKey: seq, dim: DIM, type: "web_page" });
    const derived = await db.execute(sql`SELECT chunk_id FROM ${sql.raw(`"${table}"`)}`);
    expect(derived.length).toBe(chunkRows.length);
  });

  it("prepends the page-title heading to every chunk for entity-anchor retrieval", async () => {
    const { collectionSlug } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: `${fixtureServer.url}/sundsvall-public`,
      crawlType: "crawl",
      depth: 0,
    });
    const run = await enqueueRun(source.id);
    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });

    const rows = await db.execute(sql`SELECT text FROM chunk ORDER BY chunk_no`);
    const chunks = (rows as unknown as { text: string }[]).map((r) => r.text);
    expect(chunks.length).toBeGreaterThan(0);

    // Title from the fixture is "Sundsvalls kommun — öppettider". Every chunk
    // must lead with `# {title}\n\n` so its embedding carries the entity.
    const expectedPrefix = "# Sundsvalls kommun — öppettider\n\n";
    for (const text of chunks) {
      expect(text.startsWith(expectedPrefix)).toBe(true);
    }
  });

  it("force=true re-indexes a page even when content_hash matches the existing row", async () => {
    const { collectionSlug } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: `${fixtureServer.url}/sundsvall-public`,
      crawlType: "crawl",
      depth: 0,
    });

    // Initial run — writes chunks.
    const r1 = await enqueueRun(source.id);
    await processCrawlRun(r1.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });
    const initial = (await db.execute(sql`SELECT id FROM chunk`)) as unknown as { id: string }[];
    const initialIds = new Set(initial.map((r) => r.id));
    expect(initialIds.size).toBeGreaterThan(0);

    // Force re-run with the SAME page content. content_hash will match, so
    // the default path would short-circuit. With force=true we expect the
    // chunk rows to be replaced (new UUIDs) — proves re-indexing actually
    // ran, which is what manual "force re-crawl" is for.
    const r2 = await enqueueRun(source.id, { force: true });
    await processCrawlRun(r2.id, {
      force: true,
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });
    const after = (await db.execute(sql`SELECT id FROM chunk`)) as unknown as { id: string }[];
    const afterIds = new Set(after.map((r) => r.id));
    expect(afterIds.size).toBe(initialIds.size);
    for (const id of afterIds) expect(initialIds.has(id)).toBe(false);
  });

  it("skips re-chunking when content_hash is unchanged (idempotent re-crawl)", async () => {
    const { collectionSlug } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: `${fixtureServer.url}/sundsvall-public`,
      crawlType: "crawl",
      depth: 0,
    });

    // First run — writes chunks.
    const r1 = await enqueueRun(source.id);
    await processCrawlRun(r1.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });
    const chunkRowsAfter1 = await db.execute(sql`SELECT id FROM chunk`);
    expect(chunkRowsAfter1.length).toBeGreaterThan(0);
    const firstChunkIds = (chunkRowsAfter1 as unknown as { id: string }[]).map((r) => r.id).sort();

    // Second run on the same URL with same content — chunks should NOT be replaced.
    const r2 = await enqueueRun(source.id);
    await processCrawlRun(r2.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });
    const chunkRowsAfter2 = await db.execute(sql`SELECT id FROM chunk`);
    const secondChunkIds = (chunkRowsAfter2 as unknown as { id: string }[]).map((r) => r.id).sort();
    expect(secondChunkIds).toEqual(firstChunkIds);
  });

  it("persists generic metadata without replacing chunks for unchanged text", async () => {
    const { collectionSlug } = await bootstrap();
    const url = `${fixtureServer.url}/sundsvall-public`;
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url,
      crawlType: "crawl",
      depth: 0,
    });

    const run1 = await enqueueRun(source.id);
    await processCrawlRun(run1.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
      runCrawl: async (input) => {
        await input.onPage?.({
          url,
          title: "Stable title",
          rawText: "Stable text",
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
    const chunkRowsAfter1 = await db.execute(sql`SELECT id FROM chunk ORDER BY id`);
    const firstChunkIds = (chunkRowsAfter1 as unknown as { id: string }[]).map((r) => r.id);

    const run2 = await enqueueRun(source.id);
    await processCrawlRun(run2.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
      runCrawl: async (input) => {
        await input.onPage?.({
          url,
          title: "Stable title",
          rawText: "Stable text",
          etag: null,
          lastModified: null,
          publishedAt: null,
          modifiedAt: null,
          dateSources: null,
          fetchedAt: new Date().toISOString(),
          fileLinks: [],
          metadata: { og: { title: "Stable title" } },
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

    const chunkRowsAfter2 = await db.execute(sql`SELECT id FROM chunk ORDER BY id`);
    const secondChunkIds = (chunkRowsAfter2 as unknown as { id: string }[]).map((r) => r.id);
    expect(secondChunkIds).toEqual(firstChunkIds);

    const [pageRow] = (await db.execute(
      sql`SELECT metadata FROM source_document WHERE external_id = ${url}`,
    )) as { metadata: unknown }[];
    expect(pageRow?.metadata).toEqual({ og: { title: "Stable title" } });
  });

  it("sets next_refresh_at within the next 30 minutes on insert so the sweep picks it up promptly", async () => {
    const { collectionSlug } = await bootstrap();

    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: `${fixtureServer.url}/sundsvall-public`,
      crawlType: "crawl",
      depth: 0,
    });

    const now = Date.now();
    const nextRefreshMs = source.nextRefreshAt.getTime();
    expect(nextRefreshMs).toBeGreaterThanOrEqual(now - 1_000); // allow small clock skew
    expect(nextRefreshMs).toBeLessThanOrEqual(now + 30 * 60_000 + 1_000);
  });
});

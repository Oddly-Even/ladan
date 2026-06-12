/**
 * Stale-page pruning in `processCrawlRun`.
 *
 * Pruning runs once a crawl finishes its per-page loop, gated on the
 * "clean run" predicate: any indexing error or non-removable fetch
 * failure suppresses the prune so a partial view of the catalog can't
 * delete healthy pages.
 *
 *   1. Clean, non-empty → stale pages deleted, chunks + embeddings cascade.
 *   2. Run had non-removable fetch failures → skip prune entirely.
 *   3. Exactly 50% pruned is allowed (the gate is "indexing errors / fatal
 *      fetch failures present", not a rate cap).
 *
 * Driven through the `deps.runCrawl` injection point so each case can
 * stream a fixed set of pages through the streaming callbacks without
 * spinning up a full HTTP fixture server.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chunk, crawlRun, crawlRunPage, dataSource, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { enqueueRunOrThrow } from "@/lib/sources/crawl-runs";
import { processCrawlRun } from "@/lib/indexer/process-run";
import type { CrawlPage, FailedUrl } from "@oddly-even/kravla";
import { closeQueueConnections } from "@/lib/queue/queues";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
});

async function setupSource() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "prune-cred",
    apiKey: "sk-test-prune-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "prune-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const col = await createCollection({
    slug: "prune-coll",
    name: "Prune",
    embeddingModelId: model.id,
  });
  const { source } = await createCrawlSourceForCollection(col.slug, {
    url: "http://prune.example.test",
    crawlType: "crawl",
    depth: 0,
  });
  return { col, source };
}

function fakePage(url: string, title: string, body: string): CrawlPage {
  return {
    url,
    title,
    rawText: body,
    etag: null,
    lastModified: null,
    publishedAt: null,
    modifiedAt: null,
    dateSources: null,
    fetchedAt: new Date().toISOString(),
    fileLinks: [],
  };
}

/**
 * Drive `processCrawlRun` with a fixed page set. Upstream's restructured
 * runner is streaming — it calls `input.onPage` per page and returns
 * counts only — so the test injects a `runCrawl` that drives the same
 * callbacks and returns the matching `CrawlOutcome` counts.
 */
async function runWith(
  sourceId: string,
  outcome: { ok: CrawlPage[]; failed: FailedUrl[] },
): Promise<void> {
  const run = await enqueueRunOrThrow(sourceId);
  await processCrawlRun(run.id, {
    embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    runCrawl: async (input) => {
      for (const p of outcome.ok) await input.onPage?.(p);
      for (const f of outcome.failed) await input.onFailed?.(f);
      return {
        okCount: outcome.ok.length,
        unchangedCount: 0,
        failedCount: outcome.failed.length,
        skippedCount: 0,
        skippedByContentType: 0,
      };
    },
  });
}

async function pageUrls(sourceId: string): Promise<string[]> {
  const rows = await db.execute(sql`
    SELECT sd.external_id AS url
    FROM source_document sd
    INNER JOIN data_source ds ON ds.id = sd.data_source_id
    WHERE ds.crawl_source_id = ${sourceId}
      AND sd.kind IN ('web_page', 'e_service')
  `);
  return (rows as unknown as { url: string }[]).map((r) => r.url).sort();
}

async function chunkCount(sourceId: string): Promise<number> {
  const rows = await db.execute(sql`
    SELECT COUNT(*)::int AS n
    FROM ${chunk} c
    INNER JOIN ${sourceDocument} sd ON sd.id = c.source_document_id
    INNER JOIN ${dataSource} ds ON ds.id = sd.data_source_id
    WHERE ds.crawl_source_id = ${sourceId}
  `);
  return ((rows as unknown as { n: number }[])[0]?.n ?? 0) as number;
}

describe("processCrawlRun stale-page pruning", () => {
  it("records robots-skipped URLs without failing the run", async () => {
    const { source } = await setupSource();
    const run = await enqueueRunOrThrow(source.id);

    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
      runCrawl: async (input) => {
        await input.onSkippedRobots?.({ url: `${source.url}/blocked` });
        return {
          okCount: 0,
          unchangedCount: 0,
          failedCount: 0,
          skippedCount: 0,
          skippedRobotsCount: 1,
          robotsBlockedSeed: false,
          skippedByContentType: 0,
        };
      },
    });

    const [runRow] = await db
      .select()
      .from(crawlRun)
      .where(sql`id = ${run.id}`);
    expect(runRow?.status).toBe("completed");
    expect(runRow?.terminationReason).toBe("ok");
    expect(runRow?.skippedByRobots).toBe(1);

    const [pageRow] = await db
      .select()
      .from(crawlRunPage)
      .where(sql`crawl_run_id = ${run.id}`);
    expect(pageRow?.url).toBe(`${source.url}/blocked`);
    expect(pageRow?.status).toBe("skipped_robots");
  });

  it("uses a dedicated termination reason when robots blocks the seed", async () => {
    const { source } = await setupSource();
    const run = await enqueueRunOrThrow(source.id);

    await processCrawlRun(run.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
      runCrawl: async (input) => {
        await input.onSkippedRobots?.({ url: source.url });
        return {
          okCount: 0,
          unchangedCount: 0,
          failedCount: 0,
          skippedCount: 0,
          skippedRobotsCount: 1,
          robotsBlockedSeed: true,
          skippedByContentType: 0,
        };
      },
    });

    const [runRow] = await db
      .select()
      .from(crawlRun)
      .where(sql`id = ${run.id}`);
    expect(runRow?.status).toBe("completed");
    expect(runRow?.terminationReason).toBe("robots_blocked_seed");
    expect(runRow?.skippedByRobots).toBe(1);
  });

  it("deletes pages that weren't seen in a subsequent clean crawl", async () => {
    const { source } = await setupSource();

    // First crawl: 3 pages
    await runWith(source.id, {
      ok: [
        fakePage("http://prune.example.test/a", "A", "alpha"),
        fakePage("http://prune.example.test/b", "B", "beta"),
        fakePage("http://prune.example.test/c", "C", "gamma"),
      ],
      failed: [],
    });
    expect(await pageUrls(source.id)).toEqual([
      "http://prune.example.test/a",
      "http://prune.example.test/b",
      "http://prune.example.test/c",
    ]);
    const initialChunks = await chunkCount(source.id);
    expect(initialChunks).toBeGreaterThan(0);

    // Second crawl: only A and B return — C must be pruned, with its
    // chunks (and chunk_embedding rows via cascade) cascading out.
    await runWith(source.id, {
      ok: [
        fakePage("http://prune.example.test/a", "A", "alpha"),
        fakePage("http://prune.example.test/b", "B", "beta"),
      ],
      failed: [],
    });

    expect(await pageUrls(source.id)).toEqual([
      "http://prune.example.test/a",
      "http://prune.example.test/b",
    ]);

    const remainingChunks = await chunkCount(source.id);
    expect(remainingChunks).toBeLessThan(initialChunks);
    expect(remainingChunks).toBeGreaterThan(0);
  });

  it("preserves failed pages but prunes unseen pages from a partial crawl", async () => {
    const { source } = await setupSource();

    await runWith(source.id, {
      ok: [
        fakePage("http://prune.example.test/a", "A", "alpha"),
        fakePage("http://prune.example.test/b", "B", "beta"),
        fakePage("http://prune.example.test/c", "C", "gamma"),
      ],
      failed: [],
    });

    // Second crawl: A still there, plus one fetch failure for B. C absent.
    // B should be kept because the failed callback marks existing pages as
    // seen for this run; C should be pruned because it was not explored.
    await runWith(source.id, {
      ok: [fakePage("http://prune.example.test/a", "A", "alpha")],
      failed: [
        {
          url: "http://prune.example.test/b",
          status: "http_error",
          httpStatus: 502,
          errorMessage: "bad gateway",
        },
      ],
    });

    expect(await pageUrls(source.id)).toEqual([
      "http://prune.example.test/a",
      "http://prune.example.test/b",
    ]);
  });

  it("DOES prune when the candidate set is exactly 50% of pages", async () => {
    const { source } = await setupSource();

    await runWith(source.id, {
      ok: [
        fakePage("http://prune.example.test/a", "A", "alpha"),
        fakePage("http://prune.example.test/b", "B", "beta"),
        fakePage("http://prune.example.test/c", "C", "gamma"),
        fakePage("http://prune.example.test/d", "D", "delta"),
      ],
      failed: [],
    });

    // Next crawl sees 2/4 → 50% prune rate, allowed (rail is strict ">50%").
    await runWith(source.id, {
      ok: [
        fakePage("http://prune.example.test/a", "A", "alpha"),
        fakePage("http://prune.example.test/b", "B", "beta"),
      ],
      failed: [],
    });

    expect(await pageUrls(source.id)).toEqual([
      "http://prune.example.test/a",
      "http://prune.example.test/b",
    ]);
  });
});

/**
 * Conditional-GET caching on refresh.
 *
 * Crawler sends If-None-Match / If-Modified-Since when the URL has stored
 * ETag / Last-Modified from a prior fetch. A 304 reply lands the URL in
 * the `unchanged` outcome bucket; the orchestrator bumps fetched_at and
 * skips chunk/embed entirely.
 *
 * Verifies:
 *  1. First crawl stores etag/last-modified on the source document row.
 *  2. Second crawl sends If-None-Match; server replies 304; chunk count
 *     unchanged (no re-embed work).
 *  3. Content change: server returns new etag + 200; source document updated +
 *     chunks regenerated.
 *  4. `force: true` skips cache hints — If-None-Match NOT sent.
 */
import { createServer, type Server } from "node:http";
import { AddressInfo } from "node:net";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chunk, dataSource, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startFixtureServer, type FixtureServer } from "../helpers/fixture-server";

const DIM = 1536;

/**
 * ETag-aware fixture server. Tracks the most recently observed
 * `If-None-Match` header per request so a test can assert "the client
 * sent us the right conditional header" without spying on the crawler
 * internals.
 */
type EtagServer = {
  url: string;
  setResponse: (path: string, body: string, etag: string) => void;
  lastIfNoneMatch: () => string | undefined;
  close: () => Promise<void>;
};

async function startEtagServer(): Promise<EtagServer> {
  type Entry = { body: string; etag: string };
  const responses = new Map<string, Entry>();
  let lastIfNoneMatch: string | undefined;

  const server: Server = createServer((req, res) => {
    const path = req.url ?? "/";
    lastIfNoneMatch = req.headers["if-none-match"] as string | undefined;
    const entry = responses.get(path);
    if (!entry) {
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("not found");
      return;
    }
    if (lastIfNoneMatch && lastIfNoneMatch === entry.etag) {
      res.writeHead(304, { ETag: entry.etag });
      res.end();
      return;
    }
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      ETag: entry.etag,
    });
    res.end(`<!doctype html><html><body>${entry.body}</body></html>`);
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    setResponse: (path, body, etag) => responses.set(path, { body, etag }),
    lastIfNoneMatch: () => lastIfNoneMatch,
    close: () =>
      new Promise<void>((resolve, reject) =>
        server.close((err) => (err ? reject(err) : resolve())),
      ),
  };
}

let etagServer: EtagServer;
let fixtureServer: FixtureServer;

afterAll(async () => {
  if (etagServer) await etagServer.close();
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

async function bootstrap(): Promise<{ collectionSlug: string }> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "etag-cred",
    apiKey: "sk-test-etag-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "etag-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({
    slug: "etag-coll",
    name: "ETag test",
    embeddingModelId: model.id,
  });
  return { collectionSlug: c.slug };
}

describe("conditional GET (ETag) on refresh", () => {
  it("stores ETag from the first fetch, sends If-None-Match on the second, skips re-embed on 304", async () => {
    etagServer = await startEtagServer();
    etagServer.setResponse("/page", "<p>Stable content version 1.</p>", '"v1"');

    const { collectionSlug } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: `${etagServer.url}/page`,
      crawlType: "crawl",
      depth: 0,
    });

    // First crawl: full fetch + persist + ETag stored.
    const r1 = await enqueueRun(source.id);
    await processCrawlRun(r1.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });

    const [row1] = await db
      .select({ etag: sourceDocument.etag })
      .from(sourceDocument)
      .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
      .where(eq(dataSource.crawlSourceId, source.id));
    expect(row1?.etag).toBe('"v1"');

    const chunksAfter1 = await db.execute(sql`SELECT id FROM chunk`);
    expect(chunksAfter1.length).toBeGreaterThan(0);
    const chunkIdsBefore = (chunksAfter1 as unknown as { id: string }[]).map((r) => r.id).sort();

    // Second crawl: server replies 304 because client sent If-None-Match: "v1".
    const r2 = await enqueueRun(source.id);
    await processCrawlRun(r2.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });
    expect(etagServer.lastIfNoneMatch()).toBe('"v1"');

    // Chunks unchanged — no re-embed work.
    const chunksAfter2 = await db.execute(sql`SELECT id FROM chunk`);
    const chunkIdsAfter = (chunksAfter2 as unknown as { id: string }[]).map((r) => r.id).sort();
    expect(chunkIdsAfter).toEqual(chunkIdsBefore);
  });

  it("re-embeds when the server returns a new ETag (content changed)", async () => {
    etagServer = await startEtagServer();
    etagServer.setResponse("/changing", "<p>Original body.</p>", '"v1"');

    const { collectionSlug } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: `${etagServer.url}/changing`,
      crawlType: "crawl",
      depth: 0,
    });

    const r1 = await enqueueRun(source.id);
    await processCrawlRun(r1.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });
    const chunksBefore = await db.select({ id: chunk.id }).from(chunk).orderBy(chunk.id);

    // Change the fixture: new body + new ETag.
    etagServer.setResponse(
      "/changing",
      "<p>Brand new body — totally different content.</p>",
      '"v2"',
    );

    const r2 = await enqueueRun(source.id);
    await processCrawlRun(r2.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });
    // Page row's etag should now be "v2".
    const [row] = await db
      .select({ etag: sourceDocument.etag })
      .from(sourceDocument)
      .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
      .where(eq(dataSource.crawlSourceId, source.id));
    expect(row?.etag).toBe('"v2"');

    // Chunk rows should have been replaced — different ids.
    const chunksAfter = await db.select({ id: chunk.id }).from(chunk).orderBy(chunk.id);
    expect(chunksAfter.map((c) => c.id)).not.toEqual(chunksBefore.map((c) => c.id));
  });

  it("`force: true` skips cache hints — If-None-Match is NOT sent", async () => {
    etagServer = await startEtagServer();
    etagServer.setResponse("/forced", "<p>Some content here.</p>", '"v1"');

    const { collectionSlug } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: `${etagServer.url}/forced`,
      crawlType: "crawl",
      depth: 0,
    });

    // First crawl stores etag.
    const r1 = await enqueueRun(source.id);
    await processCrawlRun(r1.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
    });
    expect(etagServer.lastIfNoneMatch()).toBeUndefined();

    // Force refresh — should NOT send If-None-Match despite the stored etag.
    const r2 = await enqueueRun(source.id, { force: true });
    await processCrawlRun(r2.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM),
      force: true,
    });
    expect(etagServer.lastIfNoneMatch()).toBeUndefined();
  });

  it("skips embedding unchanged 200 OK bodies without validators", async () => {
    fixtureServer = await startFixtureServer([
      { path: "/no-validator", title: "Stable", bodyHtml: "<p>Stable body.</p>" },
    ]);

    const { collectionSlug } = await bootstrap();
    const { source } = await createCrawlSourceForCollection(collectionSlug, {
      url: `${fixtureServer.url}/no-validator`,
      crawlType: "crawl",
      depth: 0,
    });

    let embedCalls = 0;
    const base = deterministicEmbedder(DIM);
    const embedder = async () => ({
      ...base,
      async doEmbed(input: Parameters<typeof base.doEmbed>[0]) {
        embedCalls += 1;
        return base.doEmbed(input);
      },
    });

    const r1 = await enqueueRun(source.id);
    await processCrawlRun(r1.id, { embeddingModelFactory: embedder });
    expect(embedCalls).toBe(1);

    const r2 = await enqueueRun(source.id);
    await processCrawlRun(r2.id, { embeddingModelFactory: embedder });
    expect(embedCalls).toBe(1);
  });
});

/**
 * Sub-scope crawl reuse.
 *
 * A sub-scope links an already-indexed crawl to a (narrower) collection,
 * reusing the parent's already-fetched pages under a path prefix instead of
 * running a second crawl.
 *
 * Covers:
 *   1. Backfill into a same-model collection embeds nothing (Tier-1 cache
 *      hits) and copies only in-prefix pages.
 *   2. Backfill works with the fixture network unavailable (no re-fetch) and
 *      re-embeds for a different model.
 *   3. A later parent run propagates only in-prefix changes to the sub-scope.
 *   4. Search over the sub-scope's collection returns only in-prefix pages.
 *   5. Parent delete is blocked while a sub-scope link exists; a second link
 *      into the same collection is rejected.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";

import { db } from "@/lib/db/client";
import { dataSource, sourceDocument } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import {
  createCrawlSourceForCollection,
  createSubScopeForCollection,
  deleteCrawlSource,
  linkExistingCrawlSourceToCollection,
} from "@/lib/sources/crawl-sources";
import { collectionSource } from "@/lib/db/schema";
import { processCrawlRun } from "@/lib/indexer/process-run";
import { enqueueRunOrThrow as enqueueRun } from "@/lib/sources/crawl-runs";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";
import { searchKnowledge } from "@/lib/mcp/search-service";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { reconcileCollection } from "../helpers/reconcile";

const DIM = 1536;
const BASE = "https://example.com";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, collection_source, data_source, source_document, chunk, audit_log RESTART IDENTITY CASCADE`,
  );
  await crawlQueue().obliterate({ force: true });
});

/** Wraps the deterministic embedder with a call counter over embedded values. */
function countingEmbedder(dim: number): {
  embedder: EmbeddingModelV3;
  embeddedValues: () => number;
} {
  const base = deterministicEmbedder(dim);
  let embedded = 0;
  return {
    embedder: {
      ...base,
      async doEmbed(opts) {
        embedded += opts.values.length;
        return base.doEmbed(opts);
      },
    },
    embeddedValues: () => embedded,
  };
}

type Page = { path: string; title: string; text: string };

/** Run the parent crawl, emitting `pages` via an injected crawler (no HTTP). */
async function runParentCrawl(sourceId: string, pages: Page[], base: string = BASE): Promise<void> {
  const run = await enqueueRun(sourceId);
  await processCrawlRun(run.id, {
    embeddingModelFactory: async () => deterministicEmbedder(DIM),
    runCrawl: async (input) => {
      for (const p of pages) {
        await input.onPage?.({
          url: `${base}${p.path}`,
          title: p.title,
          rawText: p.text,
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
        okCount: pages.length,
        unchangedCount: 0,
        failedCount: 0,
        skippedCount: 0,
        skippedByContentType: 0,
      };
    },
  });
}

async function bootstrap() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "subscope-cred",
    apiKey: "sk-test-subscope-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "subscope-model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  // Parent collection (whole site) on model M.
  const parentColl = await createCollection({
    slug: "parent-coll",
    name: "Parent",
    embeddingModelId: model.id,
  });
  const { source } = await createCrawlSourceForCollection(parentColl.slug, {
    url: BASE,
    crawlType: "crawl",
    depth: 0,
  });
  return { cred, model, parentColl, source };
}

const PAGES: Page[] = [
  { path: "/", title: "Home", text: "municipal home page welcome" },
  { path: "/section/a", title: "Section A", text: "adult education enrollment details" },
  { path: "/section/b", title: "Section B", text: "adult education course catalog" },
  { path: "/other/c", title: "Other C", text: "waste collection schedule" },
];

async function docUrlsForCrawlSourceInCollection(
  crawlSourceId: string,
  collectionId: string,
): Promise<string[]> {
  const rows = await db
    .select({ url: sourceDocument.externalId })
    .from(sourceDocument)
    .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
    .where(
      sql`${dataSource.crawlSourceId} = ${crawlSourceId} AND ${sourceDocument.collectionId} = ${collectionId}`,
    );
  return rows.map((r) => r.url).sort();
}

describe("sub-scope crawl reuse", () => {
  it("backfills only in-prefix pages and embeds nothing for a same-model collection", async () => {
    const { model, source } = await bootstrap();
    await runParentCrawl(source.id, PAGES);

    // Sibling collection on the SAME embedding model.
    const subColl = await createCollection({
      slug: "sub-coll",
      name: "Vuxenutbildning",
      embeddingModelId: model.id,
    });

    const counter = countingEmbedder(DIM);
    const result = await createSubScopeForCollection(
      subColl.slug,
      { parentCrawlSourceId: source.id, pathPrefix: `${BASE}/section` },
      { embeddingModelFactory: async () => counter.embedder },
    );

    expect(result.backfilledPages).toBe(2);
    // Same model + identical chunk text → every chunk is a Tier-1 cache hit.
    expect(counter.embeddedValues()).toBe(0);

    const urls = await docUrlsForCrawlSourceInCollection(source.id, subColl.id);
    expect(urls).toEqual([`${BASE}/section/a`, `${BASE}/section/b`]);
  });

  it("backfills for a different model without any network fetch", async () => {
    const { cred, source } = await bootstrap();
    await runParentCrawl(source.id, PAGES);

    // A DIFFERENT embedding model → backfill must actually embed.
    const model2 = await createEmbeddingModel({
      name: "subscope-model-2",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-large",
      dim: DIM,
    });
    const subColl = await createCollection({
      slug: "sub-coll-2",
      name: "Other model",
      embeddingModelId: model2.id,
    });

    const counter = countingEmbedder(DIM);
    // No fixture server is running anywhere in this test — backfill reads the
    // parent's stored pages from the DB, proving it never re-fetches.
    const result = await createSubScopeForCollection(
      subColl.slug,
      { parentCrawlSourceId: source.id, pathPrefix: `${BASE}/section` },
      { embeddingModelFactory: async () => counter.embedder },
    );

    expect(result.backfilledPages).toBe(2);
    expect(counter.embeddedValues()).toBeGreaterThan(0);
  });

  it("propagates only in-prefix changes on a later parent run", async () => {
    const { model, source } = await bootstrap();
    await runParentCrawl(source.id, PAGES);

    const subColl = await createCollection({
      slug: "sub-coll-3",
      name: "Sync",
      embeddingModelId: model.id,
    });
    await createSubScopeForCollection(subColl.slug, {
      parentCrawlSourceId: source.id,
      pathPrefix: `${BASE}/section`,
    });

    // A real re-crawl re-emits the whole site: one in-prefix page changes and a
    // new out-of-prefix page appears.
    await runParentCrawl(source.id, [
      { path: "/", title: "Home", text: "municipal home page welcome" },
      { path: "/section/a", title: "Section A", text: "adult education enrollment UPDATED" },
      { path: "/section/b", title: "Section B", text: "adult education course catalog" },
      { path: "/other/c", title: "Other C", text: "waste collection schedule" },
      { path: "/other/d", title: "Other D", text: "snow plowing routes" },
    ]);

    const urls = await docUrlsForCrawlSourceInCollection(source.id, subColl.id);
    // The new out-of-prefix page must NOT appear in the sub-scope collection.
    expect(urls).toEqual([`${BASE}/section/a`, `${BASE}/section/b`]);

    const [updated] = await db
      .select({ rawText: sourceDocument.rawText })
      .from(sourceDocument)
      .innerJoin(dataSource, eq(dataSource.id, sourceDocument.dataSourceId))
      .where(
        sql`${dataSource.crawlSourceId} = ${source.id} AND ${sourceDocument.collectionId} = ${subColl.id} AND ${sourceDocument.externalId} = ${`${BASE}/section/a`}`,
      );
    expect(updated?.rawText).toContain("UPDATED");
  });

  it("makes only in-prefix pages searchable in the sub-scope collection", async () => {
    const { model, source } = await bootstrap();
    await runParentCrawl(source.id, PAGES);

    const subColl = await createCollection({
      slug: "sub-coll-4",
      name: "Searchable",
      embeddingModelId: model.id,
    });
    await createSubScopeForCollection(subColl.slug, {
      parentCrawlSourceId: source.id,
      pathPrefix: `${BASE}/section`,
    });
    await reconcileCollection(subColl.id);

    const embedder = deterministicEmbedder(DIM);
    const hits = await searchKnowledge(
      {
        collectionIds: [subColl.id],
        query: "adult education",
        topK: 10,
        types: ["web_page"],
      },
      {
        embedQuery: async () => {
          const out = await embedder.doEmbed({ values: ["adult education"] });
          const first = out.embeddings[0];
          if (!first) throw new Error("no embedding");
          return first;
        },
      },
    );

    expect(hits.length).toBeGreaterThan(0);
    // The collection physically contains only in-prefix pages, so no search
    // over it can ever surface the out-of-prefix /other/* content.
    for (const hit of hits) {
      expect(hit.source_url?.startsWith(`${BASE}/section`)).toBe(true);
    }
  });

  it("resolves a www/apex host mismatch via the parent's origin", async () => {
    const cred = await createProviderCredential({
      kind: "openai",
      label: "www-cred",
      apiKey: "sk-test-www-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "www-model",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    const parentColl = await createCollection({
      slug: "www-parent",
      name: "WWW parent",
      embeddingModelId: model.id,
    });
    const { source } = await createCrawlSourceForCollection(parentColl.slug, {
      url: "https://www.example.com",
      crawlType: "crawl",
      depth: 0,
    });

    // Index pages under whatever host the parent canonicalized to.
    const parentOrigin = new URL(source.url).origin;
    await runParentCrawl(
      source.id,
      [
        { path: "/section/a", title: "A", text: "adult education" },
        { path: "/other/c", title: "C", text: "waste schedule" },
      ],
      parentOrigin,
    );

    const subColl = await createCollection({
      slug: "www-sub",
      name: "WWW sub",
      embeddingModelId: model.id,
    });
    // Operator types the OPPOSITE www-ness of the parent's host.
    const typedOrigin = parentOrigin.includes("://www.")
      ? parentOrigin.replace("://www.", "://")
      : parentOrigin.replace("://", "://www.");

    const result = await createSubScopeForCollection(subColl.slug, {
      parentCrawlSourceId: source.id,
      pathPrefix: `${typedOrigin}/section`,
    });

    // The stored prefix adopts the parent's host, so backfill actually matches.
    expect(result.pathPrefix).toBe(`${parentOrigin}/section`);
    expect(result.backfilledPages).toBe(1);
    const urls = await docUrlsForCrawlSourceInCollection(source.id, subColl.id);
    expect(urls).toEqual([`${parentOrigin}/section/a`]);
  });

  it("blocks parent delete while a sub-scope exists and rejects a duplicate link", async () => {
    const { model, source } = await bootstrap();
    await runParentCrawl(source.id, PAGES);

    const subColl = await createCollection({
      slug: "sub-coll-5",
      name: "Edge",
      embeddingModelId: model.id,
    });
    await createSubScopeForCollection(subColl.slug, {
      parentCrawlSourceId: source.id,
      pathPrefix: `${BASE}/section`,
    });

    const del = await deleteCrawlSource(source.id);
    expect(del.kind).toBe("still-linked");

    // A second link into the same collection (the PK collision case) is rejected.
    await expect(
      createSubScopeForCollection(subColl.slug, {
        parentCrawlSourceId: source.id,
        pathPrefix: `${BASE}/section/a`,
      }),
    ).rejects.toThrow(/already linked/);
  });
});

describe("link existing crawl source (whole-site)", () => {
  it("backfills the whole site into a same-model collection at zero embedding cost", async () => {
    const { model, source } = await bootstrap();
    await runParentCrawl(source.id, PAGES);

    // Sibling collection on the SAME embedding model.
    const sibling = await createCollection({
      slug: "link-coll",
      name: "Sibling",
      embeddingModelId: model.id,
    });

    const counter = countingEmbedder(DIM);
    const result = await linkExistingCrawlSourceToCollection(sibling.slug, source.id, {
      embeddingModelFactory: async () => counter.embedder,
    });

    expect(result.alreadyLinked).toBe(false);
    // Whole site — every page, not a prefix subset.
    expect(result.backfilledPages).toBe(PAGES.length);
    // Same model + identical chunk text → every chunk is a Tier-1 cache hit.
    expect(counter.embeddedValues()).toBe(0);

    const urls = await docUrlsForCrawlSourceInCollection(source.id, sibling.id);
    expect(urls).toEqual(PAGES.map((p) => `${BASE}${p.path}`).sort());
  });

  it("re-embeds the whole site for a different model without any network fetch", async () => {
    const { cred, source } = await bootstrap();
    await runParentCrawl(source.id, PAGES);

    const model2 = await createEmbeddingModel({
      name: "link-model-2",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-large",
      dim: DIM,
    });
    const sibling = await createCollection({
      slug: "link-coll-2",
      name: "Other model",
      embeddingModelId: model2.id,
    });

    const counter = countingEmbedder(DIM);
    const result = await linkExistingCrawlSourceToCollection(sibling.slug, source.id, {
      embeddingModelFactory: async () => counter.embedder,
    });

    expect(result.backfilledPages).toBe(PAGES.length);
    expect(counter.embeddedValues()).toBeGreaterThan(0);
  });

  it("makes the linked source searchable across the whole site", async () => {
    const { model, source } = await bootstrap();
    await runParentCrawl(source.id, PAGES);

    const sibling = await createCollection({
      slug: "link-coll-3",
      name: "Searchable",
      embeddingModelId: model.id,
    });
    await linkExistingCrawlSourceToCollection(sibling.slug, source.id);
    await reconcileCollection(sibling.id);

    const embedder = deterministicEmbedder(DIM);
    const hits = await searchKnowledge(
      {
        collectionIds: [sibling.id],
        query: "waste collection",
        topK: 10,
        types: ["web_page"],
      },
      {
        embedQuery: async () => {
          const out = await embedder.doEmbed({ values: ["waste collection"] });
          const first = out.embeddings[0];
          if (!first) throw new Error("no embedding");
          return first;
        },
      },
    );

    // Out-of-"section" page is reachable too — a whole-site link, not a prefix.
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.some((h) => h.source_url === `${BASE}/other/c`)).toBe(true);
  });

  it("is idempotent — re-linking is a no-op with no duplicate rows", async () => {
    const { model, source } = await bootstrap();
    await runParentCrawl(source.id, PAGES);

    const sibling = await createCollection({
      slug: "link-coll-4",
      name: "Idempotent",
      embeddingModelId: model.id,
    });
    await linkExistingCrawlSourceToCollection(sibling.slug, source.id);
    const second = await linkExistingCrawlSourceToCollection(sibling.slug, source.id);

    expect(second.alreadyLinked).toBe(true);
    expect(second.backfilledPages).toBe(0);

    const links = await db
      .select({ crawlSourceId: collectionSource.crawlSourceId })
      .from(collectionSource)
      .where(
        sql`${collectionSource.collectionId} = ${sibling.id} AND ${collectionSource.crawlSourceId} = ${source.id}`,
      );
    expect(links.length).toBe(1);
  });
});

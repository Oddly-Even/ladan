/**
 * Source-level dedup on create: when a caller registers a URL that already
 * has a matching `crawl_source` (same URL + crawl config + embedding model
 * via at least one linked collection), reuse the existing row by inserting
 * a `collection_source` link only. No new `crawl_source`, no re-fetch, no
 * re-embed. The new collection inherits all existing pages/chunks/embeddings.
 *
 * Embedding-model match is part of the dedup key because chunk embeddings
 * are model-specific and the worker picks "first linked collection's model"
 * at `src/lib/indexer/process-run.ts:71` — sharing across models would
 * silently use the wrong vectors.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

vi.mock("@/lib/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/session")>();
  return {
    ...actual,
    requireSessionApi: async () => ({
      session: {
        userId: "00000000-0000-0000-0000-000000000001",
        issuer: "local" as const,
        mustChangeCredentials: false,
        issuedAt: 0,
        expiresAt: Number.MAX_SAFE_INTEGER,
      },
      denied: null,
    }),
    getSession: async () => null,
  };
});

import { db } from "@/lib/db/client";
import { collectionSource, crawlSource } from "@/lib/db/schema";
import { POST as createSourceRoute } from "@/app/api/collections/[slug]/sources/route";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, provider_credential, crawl_source, crawl_run, page, chunk, audit_log RESTART IDENTITY CASCADE`,
  );
  const schedulers = await crawlQueue().getJobSchedulers();
  for (const s of schedulers) {
    await crawlQueue().removeJobScheduler(s.key);
  }
});

async function makeEmbeddingModel(label: string): Promise<{ id: string }> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${label}-cred`,
    apiKey: `sk-test-${label}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${label}-model`,
    providerCredentialId: cred.id,
    modelName: `embedding-${label}`,
    dim: DIM,
  });
  return { id: model.id };
}

async function makeCollection(slug: string, embeddingModelId: string): Promise<{ slug: string }> {
  const c = await createCollection({ slug, name: `Collection ${slug}`, embeddingModelId });
  return { slug: c.slug };
}

describe("createCrawlSourceForCollection — source-level dedup", () => {
  it("reuses an existing source when URL + config + embedding model all match", async () => {
    const { id: modelId } = await makeEmbeddingModel("shared");
    const { slug: a } = await makeCollection("dedup-a", modelId);
    const { slug: b } = await makeCollection("dedup-b", modelId);

    const first = await createCrawlSourceForCollection(a, {
      url: "https://example.com/shared",
      crawlType: "crawl",
      depth: 1,
    });
    expect(first.reused).toBe(false);

    const second = await createCrawlSourceForCollection(b, {
      url: "https://example.com/shared",
      crawlType: "crawl",
      depth: 1,
    });
    expect(second.reused).toBe(true);
    expect(second.source.id).toBe(first.source.id);

    // Only one crawl_source row.
    const sources = await db.select().from(crawlSource);
    expect(sources).toHaveLength(1);

    // Both collections linked.
    const links = await db
      .select()
      .from(collectionSource)
      .where(sql`crawl_source_id = ${first.source.id}`);
    expect(links).toHaveLength(2);
  });

  it("creates a NEW source when the target collection uses a different embedding model", async () => {
    const { id: modelA } = await makeEmbeddingModel("alpha");
    const { id: modelB } = await makeEmbeddingModel("beta");
    const { slug: a } = await makeCollection("dedup-modelA", modelA);
    const { slug: b } = await makeCollection("dedup-modelB", modelB);

    const first = await createCrawlSourceForCollection(a, {
      url: "https://example.com/cross-model",
      crawlType: "crawl",
      depth: 0,
    });
    const second = await createCrawlSourceForCollection(b, {
      url: "https://example.com/cross-model",
      crawlType: "crawl",
      depth: 0,
    });

    expect(second.reused).toBe(false);
    expect(second.source.id).not.toBe(first.source.id);

    const sources = await db.select().from(crawlSource);
    expect(sources).toHaveLength(2);
  });

  it("creates a NEW source when crawl depth differs (same URL, same model)", async () => {
    const { id: modelId } = await makeEmbeddingModel("depths");
    const { slug } = await makeCollection("dedup-depth", modelId);
    const { slug: other } = await makeCollection("dedup-depth-other", modelId);

    const shallow = await createCrawlSourceForCollection(slug, {
      url: "https://example.com/depth",
      crawlType: "crawl",
      depth: 0,
    });
    const deep = await createCrawlSourceForCollection(other, {
      url: "https://example.com/depth",
      crawlType: "crawl",
      depth: 3,
    });

    expect(deep.reused).toBe(false);
    expect(deep.source.id).not.toBe(shallow.source.id);
    const sources = await db.select().from(crawlSource);
    expect(sources).toHaveLength(2);
  });

  it("is idempotent when the same collection re-registers the same URL+config", async () => {
    const { id: modelId } = await makeEmbeddingModel("idem");
    const { slug } = await makeCollection("dedup-idem", modelId);

    const first = await createCrawlSourceForCollection(slug, {
      url: "https://example.com/idem",
      crawlType: "crawl",
      depth: 0,
    });
    const second = await createCrawlSourceForCollection(slug, {
      url: "https://example.com/idem",
      crawlType: "crawl",
      depth: 0,
    });

    expect(second.reused).toBe(true);
    expect(second.source.id).toBe(first.source.id);

    // collection_source composite PK prevents a second link insert.
    const links = await db
      .select()
      .from(collectionSource)
      .where(sql`crawl_source_id = ${first.source.id}`);
    expect(links).toHaveLength(1);
  });
});

describe("POST /api/collections/[slug]/sources — status code reflects dedup", () => {
  it("returns 200 (not 201) when an existing source is reused", async () => {
    const { id: modelId } = await makeEmbeddingModel("http");
    const { slug: a } = await makeCollection("http-a", modelId);
    const { slug: b } = await makeCollection("http-b", modelId);

    const body = {
      url: "https://example.com/http-dedup",
      crawlType: "crawl" as const,
      depth: 0,
    };

    // First call: new source → 201.
    const r1 = await createSourceRoute(
      new Request(`http://localhost:3001/api/collections/${a}/sources`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ slug: a }) },
    );
    expect(r1.status).toBe(201);
    const j1 = (await r1.json()) as { id: string };

    // Second call from a different collection: reuse → 200.
    const r2 = await createSourceRoute(
      new Request(`http://localhost:3001/api/collections/${b}/sources`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      }),
      { params: Promise.resolve({ slug: b }) },
    );
    expect(r2.status).toBe(200);
    const j2 = (await r2.json()) as { id: string };
    expect(j2.id).toBe(j1.id);
  });
});

/**
 * Source-level dedup on create: one URL = one crawl_source row. When a
 * caller registers a URL that already has a `crawl_source`, reuse the
 * existing row by inserting a `collection_source` link only — regardless
 * of crawlType, depth, or embedding model. The unique constraint on
 * `crawl_source.url` enforces this at the DB level.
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

// Routes now gate on `requireCanApi` (RBAC). Stub it to land inside the
// handler as an authorized operator; the role matrix is covered by
// tests/integration/rbac.test.ts.
vi.mock("@/lib/auth/authz", () => ({
  requireCanApi: async () => ({ user: null, denied: null }),
}));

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
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, audit_log RESTART IDENTITY CASCADE`,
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

  it("reuses the existing source even when the target collection uses a different embedding model", async () => {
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

    expect(second.reused).toBe(true);
    expect(second.source.id).toBe(first.source.id);

    const sources = await db.select().from(crawlSource);
    expect(sources).toHaveLength(1);
  });

  it("reuses the existing source even when crawl depth differs (same URL)", async () => {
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

    expect(deep.reused).toBe(true);
    expect(deep.source.id).toBe(shallow.source.id);
    const sources = await db.select().from(crawlSource);
    expect(sources).toHaveLength(1);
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
  it("accepts and returns custom exclude URL patterns on create", async () => {
    const { id: modelId } = await makeEmbeddingModel("http-excludes");
    const { slug } = await makeCollection("http-excludes", modelId);
    const patterns = ["/search?**", "/kalender/**"];

    const res = await createSourceRoute(
      new Request(`http://localhost:3001/api/collections/${slug}/sources`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          url: "https://example.com/http-excludes",
          crawlType: "crawl",
          depth: 1,
          excludeUrlPatterns: patterns,
        }),
      }),
      { params: Promise.resolve({ slug }) },
    );

    expect(res.status).toBe(201);
    const body = (await res.json()) as { id: string; excludeUrlPatterns: string[] };
    expect(body.excludeUrlPatterns).toEqual(patterns);

    const [row] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${body.id}`);
    expect(row?.excludeUrlPatterns).toEqual(patterns);
  });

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

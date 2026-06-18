/**
 * Integration tests for the PATCH + DELETE handlers at
 * `/api/collections/[slug]/sources/[sourceId]`. Exercises the route directly
 * (not via service-layer calls) so the scope guard and audit wrapping are
 * on the path. The session auth gate is mocked — the per-route session
 * cookie behavior is covered by the proxy/middleware tests; here we just
 * need to land inside the handler with a known operator identity.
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

// The routes now gate on `requireCanApi` (RBAC). Stub it to land inside the
// handler as an authorized operator; the role matrix itself is covered by
// tests/integration/rbac.test.ts.
vi.mock("@/lib/auth/authz", () => ({
  requireCanApi: async () => ({ user: null, denied: null }),
}));

import { db } from "@/lib/db/client";
import {
  auditLog,
  collection,
  collectionSource,
  crawlSource,
  dataSource,
  sourceDocument,
  sourceDocumentRelation,
} from "@/lib/db/schema";
import {
  DELETE as routeDelete,
  PATCH as routePatch,
} from "@/app/api/collections/[slug]/sources/[sourceId]/route";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import {
  collectionsForSourcePages,
  countPagesForSource,
  createCrawlSourceForCollection,
  linkedFilesForSource,
  listPagesForSource,
  sourceStats,
} from "@/lib/sources/crawl-sources";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, audit_log RESTART IDENTITY CASCADE`,
  );
  // Redis state survives DB truncate — drop any stale schedulers from prior tests.
  const schedulers = await crawlQueue().getJobSchedulers();
  for (const s of schedulers) {
    await crawlQueue().removeJobScheduler(s.key);
  }
});

async function bootstrapCollection(slug: string): Promise<{ slug: string }> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const c = await createCollection({
    slug,
    name: `Collection ${slug}`,
    embeddingModelId: model.id,
  });
  return { slug: c.slug };
}

function patchRequest(slug: string, sourceId: string, body: unknown): Request {
  return new Request(`http://localhost:3001/api/collections/${slug}/sources/${sourceId}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

function deleteRequest(slug: string, sourceId: string): Request {
  return new Request(`http://localhost:3001/api/collections/${slug}/sources/${sourceId}`, {
    method: "DELETE",
  });
}

describe("source page listing", () => {
  it("can restrict indexed pages to pages that have linked files", async () => {
    const { slug } = await bootstrapCollection("pages-with-files");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://example.com/root",
      crawlType: "crawl",
      depth: 1,
    });
    const [ds] = await db
      .select({ id: dataSource.id, collectionId: dataSource.collectionId })
      .from(dataSource)
      .where(sql`${dataSource.crawlSourceId} = ${source.id}::uuid`)
      .limit(1);
    if (!ds) throw new Error("expected web data_source");
    const [collectionRow] = await db
      .select({ embeddingModelId: collection.embeddingModelId })
      .from(collection)
      .where(sql`${collection.slug} = ${slug}`)
      .limit(1);
    if (!collectionRow) throw new Error("expected collection");

    const withFileUrl = "https://example.com/with-file";
    const withoutFileUrl = "https://example.com/without-file";
    const [withFile, withoutFile, linkedFile] = await db
      .insert(sourceDocument)
      .values([
        {
          collectionId: ds.collectionId,
          dataSourceId: ds.id,
          kind: "web_page",
          externalId: withFileUrl,
          uri: withFileUrl,
          contentHash: Buffer.from("with-file"),
          title: "With file",
          rawText: "page with file",
          embeddingModelId: collectionRow.embeddingModelId,
          fetchedAt: new Date("2026-01-01T00:00:00Z"),
          effectiveDate: new Date("2026-01-01T00:00:00Z"),
        },
        {
          collectionId: ds.collectionId,
          dataSourceId: ds.id,
          kind: "web_page",
          externalId: withoutFileUrl,
          uri: withoutFileUrl,
          contentHash: Buffer.from("without-file"),
          title: "Without file",
          rawText: "plain page",
          embeddingModelId: collectionRow.embeddingModelId,
          fetchedAt: new Date("2026-01-02T00:00:00Z"),
          effectiveDate: new Date("2026-01-02T00:00:00Z"),
        },
        {
          collectionId: ds.collectionId,
          dataSourceId: ds.id,
          kind: "file",
          externalId: "https://example.com/file.pdf",
          uri: "https://example.com/file.pdf",
          contentHash: Buffer.from("linked-file"),
          title: "Linked file",
          rawText: "file content",
          mimeType: "application/pdf",
          metadata: { linkedFromUrl: withFileUrl },
          embeddingModelId: collectionRow.embeddingModelId,
          fetchedAt: new Date("2026-01-03T00:00:00Z"),
          effectiveDate: new Date("2026-01-03T00:00:00Z"),
        },
      ])
      .returning();
    if (!withFile || !withoutFile || !linkedFile) throw new Error("test setup failed");

    await db.insert(sourceDocumentRelation).values({
      parentDocumentId: withFile.id,
      childDocumentId: linkedFile.id,
      relationType: "attachment",
    });

    await expect(countPagesForSource(source.id)).resolves.toBe(2);
    await expect(countPagesForSource(source.id, { withLinkedFiles: true })).resolves.toBe(1);
    await expect(listPagesForSource(source.id, { withLinkedFiles: true })).resolves.toMatchObject([
      { url: withFileUrl },
    ]);

    const linkedFiles = await linkedFilesForSource(source.id);
    expect(linkedFiles.get(withFileUrl)?.[0]?.fetchedAt).toBeInstanceOf(Date);
  });

  it("dedupes counts/list and aggregates collections when a source spans several kunskapsytor", async () => {
    const { slug } = await bootstrapCollection("pages-multi-collection");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://multi.example.com/root",
      crawlType: "crawl",
      depth: 1,
    });
    const [dsA] = await db
      .select()
      .from(dataSource)
      .where(sql`${dataSource.crawlSourceId} = ${source.id}::uuid`)
      .limit(1);
    if (!dsA) throw new Error("expected web data_source");
    const [collA] = await db
      .select({
        id: collection.id,
        name: collection.name,
        embeddingModelId: collection.embeddingModelId,
      })
      .from(collection)
      .where(sql`${collection.slug} = ${slug}`)
      .limit(1);
    if (!collA) throw new Error("expected collection A");

    // A second kunskapsyta the same crawl source is linked to — this is what
    // produces the (page × collection) fan-out the dedup must collapse.
    const collB = await createCollection({
      slug: "pages-multi-collection-b",
      name: "Bygglovsassistent",
      embeddingModelId: collA.embeddingModelId,
    });
    await db.insert(collectionSource).values({ collectionId: collB.id, crawlSourceId: source.id });
    const [dsB] = await db
      .insert(dataSource)
      .values({
        collectionId: collB.id,
        kind: dsA.kind,
        name: dsA.name,
        slug: dsA.slug,
        crawlSourceId: source.id,
        config: dsA.config,
      })
      .returning();
    if (!dsB) throw new Error("expected cloned data_source");

    const urls = ["https://multi.example.com/a", "https://multi.example.com/b"];
    const docRows = [dsA, dsB].flatMap((ds, i) =>
      urls.map((url, j) => ({
        collectionId: ds.collectionId,
        dataSourceId: ds.id,
        kind: "web_page" as const,
        externalId: url,
        uri: url,
        contentHash: Buffer.from(`${i}-${j}`),
        title: `Page ${j}`,
        rawText: "body",
        embeddingModelId: collA.embeddingModelId,
        fetchedAt: new Date(`2026-02-0${j + 1}T00:00:00Z`),
        effectiveDate: new Date(`2026-02-0${j + 1}T00:00:00Z`),
      })),
    );
    await db.insert(sourceDocument).values(docRows);

    // 2 URLs × 2 collections = 4 raw rows, but only 2 unique pages.
    const stats = await sourceStats(source.id);
    expect(stats.totalPagesIndexed).toBe(2);
    expect(stats.pageLinkages).toBe(4);

    await expect(countPagesForSource(source.id)).resolves.toBe(2);
    const pages = await listPagesForSource(source.id);
    expect(pages).toHaveLength(2);
    expect(new Set(pages.map((p) => p.url))).toEqual(new Set(urls));

    const byUrl = await collectionsForSourcePages(source.id, urls);
    expect(
      byUrl
        .get(urls[0]!)
        ?.map((c) => c.name)
        .sort(),
    ).toEqual([collA.name, "Bygglovsassistent"].sort());
  });
});

describe("PATCH /api/collections/[slug]/sources/[sourceId]", () => {
  it("updates the url and returns the public row", async () => {
    const { slug } = await bootstrapCollection("patch-url");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://example.com/old",
      crawlType: "crawl",
      depth: 1,
    });

    const res = await routePatch(
      patchRequest(slug, source.id, { url: "https://example.com/new" }),
      {
        params: Promise.resolve({ slug, sourceId: source.id }),
      },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { id: string; url: string };
    expect(body.id).toBe(source.id);
    expect(body.url).toBe("https://example.com/new");

    const [row] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(row?.url).toBe("https://example.com/new");
  });

  it("updates custom exclude URL patterns and audits the raw patterns", async () => {
    const { slug } = await bootstrapCollection("patch-excludes");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://example.com/excludes",
      crawlType: "crawl",
      depth: 1,
    });

    const patterns = ["/search?**", "/kalender/**"];
    const res = await routePatch(patchRequest(slug, source.id, { excludeUrlPatterns: patterns }), {
      params: Promise.resolve({ slug, sourceId: source.id }),
    });

    expect(res.status).toBe(200);
    const body = (await res.json()) as { excludeUrlPatterns: string[] };
    expect(body.excludeUrlPatterns).toEqual(patterns);

    const [row] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(row?.excludeUrlPatterns).toEqual(patterns);

    const [audit] = await db
      .select()
      .from(auditLog)
      .where(sql`action = 'admin.crawl_source.update'`)
      .orderBy(sql`ts DESC`)
      .limit(1);
    expect(audit?.params).toMatchObject({ collectionSlug: slug, excludeUrlPatterns: patterns });
  });

  it("persists per-source rate limits and clears them with null", async () => {
    const { slug } = await bootstrapCollection("patch-rate");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://example.com/rate",
      crawlType: "crawl",
      depth: 1,
    });

    const setRes = await routePatch(
      patchRequest(slug, source.id, { maxRequestsPerMinute: 12, requestDelaySeconds: 3 }),
      { params: Promise.resolve({ slug, sourceId: source.id }) },
    );
    expect(setRes.status).toBe(200);
    const setBody = (await setRes.json()) as {
      maxRequestsPerMinute: number | null;
      requestDelaySeconds: number | null;
    };
    expect(setBody.maxRequestsPerMinute).toBe(12);
    expect(setBody.requestDelaySeconds).toBe(3);

    const [afterSet] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(afterSet?.maxRequestsPerMinute).toBe(12);
    expect(afterSet?.requestDelaySeconds).toBe(3);

    // null resets a field to the deployment default without touching the other.
    const clearRes = await routePatch(
      patchRequest(slug, source.id, { requestDelaySeconds: null }),
      {
        params: Promise.resolve({ slug, sourceId: source.id }),
      },
    );
    expect(clearRes.status).toBe(200);

    const [afterClear] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(afterClear?.requestDelaySeconds).toBeNull();
    expect(afterClear?.maxRequestsPerMinute).toBe(12);
  });

  it("toggles autoRefresh off (manual) and back on, defaulting to true on create", async () => {
    const { slug } = await bootstrapCollection("patch-autorefresh");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://example.com/autorefresh",
      crawlType: "crawl",
      depth: 0,
    });

    // Create default: scheduled.
    const [created] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(created?.autoRefresh).toBe(true);

    // Flip to manual.
    const offRes = await routePatch(patchRequest(slug, source.id, { autoRefresh: false }), {
      params: Promise.resolve({ slug, sourceId: source.id }),
    });
    expect(offRes.status).toBe(200);
    const offBody = (await offRes.json()) as { autoRefresh: boolean };
    expect(offBody.autoRefresh).toBe(false);
    const [afterOff] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(afterOff?.autoRefresh).toBe(false);

    // Flip back to scheduled.
    const onRes = await routePatch(patchRequest(slug, source.id, { autoRefresh: true }), {
      params: Promise.resolve({ slug, sourceId: source.id }),
    });
    expect(onRes.status).toBe(200);
    const [afterOn] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(afterOn?.autoRefresh).toBe(true);
  });

  it("returns 404 when the source is not linked to the named collection", async () => {
    const { slug: slugA } = await bootstrapCollection("patch-a");
    const { slug: slugB } = await bootstrapCollection("patch-b");
    const { source } = await createCrawlSourceForCollection(slugA, {
      url: "https://example.com/scoped",
      crawlType: "crawl",
      depth: 0,
    });

    const res = await routePatch(
      patchRequest(slugB, source.id, { url: "https://example.com/sneak" }),
      { params: Promise.resolve({ slug: slugB, sourceId: source.id }) },
    );
    expect(res.status).toBe(404);

    // Source untouched.
    const [row] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(row?.url).toBe("https://example.com/scoped");
  });

  it("rejects a malformed body with 400 and includes Zod issues", async () => {
    const { slug } = await bootstrapCollection("patch-bad");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://example.com/bad",
      crawlType: "crawl",
      depth: 0,
    });

    const res = await routePatch(patchRequest(slug, source.id, { depth: -1 }), {
      params: Promise.resolve({ slug, sourceId: source.id }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string; issues: unknown[] };
    expect(body.error).toBe("validation");
    expect(Array.isArray(body.issues)).toBe(true);
  });
});

describe("DELETE /api/collections/[slug]/sources/[sourceId]", () => {
  it("unlinks from one collection while the source survives in another", async () => {
    const { slug: slugA } = await bootstrapCollection("del-a");
    const { slug: slugB } = await bootstrapCollection("del-b");
    const { source } = await createCrawlSourceForCollection(slugA, {
      url: "https://example.com/shared",
      crawlType: "crawl",
      depth: 0,
    });
    // Link to second collection too.
    const [b] = await db
      .select({ id: collection.id })
      .from(collection)
      .where(sql`slug = ${slugB}`);
    if (!b) throw new Error("test setup: collection B missing");
    await db.insert(collectionSource).values({ collectionId: b.id, crawlSourceId: source.id });

    const res = await routeDelete(deleteRequest(slugA, source.id), {
      params: Promise.resolve({ slug: slugA, sourceId: source.id }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ unlinked: true, deleted: false, remainingLinkCount: 1 });

    // Source row still present.
    const [row] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(row).toBeDefined();
  });

  it("cascade-deletes the source when the unlink drops its last link", async () => {
    const { slug } = await bootstrapCollection("del-cascade");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://example.com/last",
      crawlType: "crawl",
      depth: 0,
    });

    const res = await routeDelete(deleteRequest(slug, source.id), {
      params: Promise.resolve({ slug, sourceId: source.id }),
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ unlinked: true, deleted: true, remainingLinkCount: 0 });

    // Source gone.
    const [row] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(row).toBeUndefined();
  });

  it("returns 404 when the source isn't linked to the named collection", async () => {
    const { slug: slugA } = await bootstrapCollection("del-scope-a");
    const { slug: slugB } = await bootstrapCollection("del-scope-b");
    const { source } = await createCrawlSourceForCollection(slugA, {
      url: "https://example.com/scoped",
      crawlType: "crawl",
      depth: 0,
    });

    const res = await routeDelete(deleteRequest(slugB, source.id), {
      params: Promise.resolve({ slug: slugB, sourceId: source.id }),
    });
    expect(res.status).toBe(404);

    const [row] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(row).toBeDefined();
  });
});

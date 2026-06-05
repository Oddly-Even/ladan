/**
 * Integration tests for crawl-source update + unlink. The REST handlers that
 * used to wrap these were removed (config is authored through the config
 * document now), so the tests drive the underlying command/service layer
 * directly: `updateSourceCommand` / `unlinkSourceCommand` plus
 * `loadCrawlSourceInCollection` for the collection-scope guard.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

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
import { authzFromActor } from "@/lib/auth/authz-context";
import { unlinkSourceCommand, updateSourceCommand } from "@/lib/commands/sources";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import {
  countPagesForSource,
  createCrawlSourceForCollection,
  linkedFilesForSource,
  listPagesForSource,
  loadCrawlSourceInCollection,
} from "@/lib/sources/crawl-sources";
import { closeQueueConnections, crawlQueue } from "@/lib/queue/queues";

const DIM = 1536;

const admin = authzFromActor({ kind: "operator", userId: "u1", role: "admin" });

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
});

describe("updateSourceCommand", () => {
  it("updates the url and returns the public row", async () => {
    const { slug } = await bootstrapCollection("patch-url");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://example.com/old",
      crawlType: "crawl",
      depth: 1,
    });

    const updated = await updateSourceCommand(admin, slug, source.id, {
      url: "https://example.com/new",
    });
    expect(updated.id).toBe(source.id);
    expect(updated.url).toBe("https://example.com/new");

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
    const updated = await updateSourceCommand(admin, slug, source.id, {
      excludeUrlPatterns: patterns,
    });
    expect(updated.excludeUrlPatterns).toEqual(patterns);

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

    const set = await updateSourceCommand(admin, slug, source.id, {
      maxRequestsPerMinute: 12,
      requestDelaySeconds: 3,
    });
    expect(set.maxRequestsPerMinute).toBe(12);
    expect(set.requestDelaySeconds).toBe(3);

    const [afterSet] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(afterSet?.maxRequestsPerMinute).toBe(12);
    expect(afterSet?.requestDelaySeconds).toBe(3);

    // null resets a field to the deployment default without touching the other.
    await updateSourceCommand(admin, slug, source.id, { requestDelaySeconds: null });

    const [afterClear] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(afterClear?.requestDelaySeconds).toBeNull();
    expect(afterClear?.maxRequestsPerMinute).toBe(12);
  });

  it("scope guard: a source is not loadable through a collection it isn't linked to", async () => {
    const { slug: slugA } = await bootstrapCollection("patch-a");
    const { slug: slugB } = await bootstrapCollection("patch-b");
    const { source } = await createCrawlSourceForCollection(slugA, {
      url: "https://example.com/scoped",
      crawlType: "crawl",
      depth: 0,
    });

    // The collection-scoped loader (what the route used to 404 on) returns null
    // when the source isn't linked to the named collection.
    await expect(loadCrawlSourceInCollection(slugB, source.id)).resolves.toBeNull();
    await expect(loadCrawlSourceInCollection(slugA, source.id)).resolves.not.toBeNull();

    // Source untouched.
    const [row] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(row?.url).toBe("https://example.com/scoped");
  });
});

describe("unlinkSourceCommand", () => {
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

    const result = await unlinkSourceCommand(admin, slugA, source.id);
    expect(result).toEqual({ kind: "unlinked", remainingLinkCount: 1 });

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

    const result = await unlinkSourceCommand(admin, slug, source.id);
    expect(result).toEqual({ kind: "unlinked-and-deleted" });

    // Source gone.
    const [row] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(row).toBeUndefined();
  });

  it("returns not-linked when the source isn't linked to the named collection", async () => {
    const { slug: slugA } = await bootstrapCollection("del-scope-a");
    const { slug: slugB } = await bootstrapCollection("del-scope-b");
    const { source } = await createCrawlSourceForCollection(slugA, {
      url: "https://example.com/scoped",
      crawlType: "crawl",
      depth: 0,
    });

    const result = await unlinkSourceCommand(admin, slugB, source.id);
    expect(result).toEqual({ kind: "not-linked" });

    const [row] = await db
      .select()
      .from(crawlSource)
      .where(sql`id = ${source.id}`);
    expect(row).toBeDefined();
  });
});

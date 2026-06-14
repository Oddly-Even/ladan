/**
 * Per-page delete for crawled content (`deleteCrawledPageCommand`) — the
 * right-to-erasure path:
 *
 *   1. Deletes the page's `source_document` rows across every collection the
 *      source is linked to (chunks cascade), leaves siblings untouched.
 *   2. Appends an exact-URL exclude pattern so the next crawl run skips the
 *      page; `excludeFromFutureCrawls: false` leaves the patterns alone.
 *   3. Lands one `admin.crawl_page.delete` audit row.
 *   4. RBAC: a viewer cannot delete pages.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { isExcludedCrawlUrl } from "@oddly-even/kravla";

import { db } from "@/lib/db/client";
import {
  auditLog,
  chunk,
  collection,
  crawlSource,
  dataSource,
  sourceDocument,
} from "@/lib/db/schema";
import { makeAuthzContext, AuthzError, type AuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import { deleteCrawledPageCommand } from "@/lib/commands/sources";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import {
  createCrawlSourceForCollection,
  linkExistingCrawlSourceToCollection,
} from "@/lib/sources/crawl-sources";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, audit_log RESTART IDENTITY CASCADE`,
  );
});

function ctx(role: "admin" | "viewer"): AuthzContext {
  return makeAuthzContext({
    actorKind: "operator",
    actorRef: `user-${role}`,
    ability: abilityForRole(role),
  });
}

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

/** Insert a web_page document (plus one chunk) for every data_source of the crawl source. */
async function seedPage(crawlSourceId: string, url: string, text: string): Promise<string[]> {
  const targets = await db
    .select({ dataSourceId: dataSource.id, collectionId: dataSource.collectionId })
    .from(dataSource)
    .where(sql`${dataSource.crawlSourceId} = ${crawlSourceId}::uuid`);
  const docIds: string[] = [];
  for (const target of targets) {
    const [c] = await db
      .select({ embeddingModelId: collection.embeddingModelId })
      .from(collection)
      .where(sql`${collection.id} = ${target.collectionId}::uuid`)
      .limit(1);
    if (!c) throw new Error("test setup: collection missing");
    const [doc] = await db
      .insert(sourceDocument)
      .values({
        collectionId: target.collectionId,
        dataSourceId: target.dataSourceId,
        kind: "web_page",
        externalId: url,
        uri: url,
        contentHash: Buffer.from(text),
        title: url,
        rawText: text,
        embeddingModelId: c.embeddingModelId,
        fetchedAt: new Date("2026-01-01T00:00:00Z"),
        effectiveDate: new Date("2026-01-01T00:00:00Z"),
      })
      .returning({ id: sourceDocument.id });
    if (!doc) throw new Error("test setup: document insert failed");
    await db.insert(chunk).values({
      sourceDocumentId: doc.id,
      embeddingModelId: c.embeddingModelId,
      chunkNo: 0,
      text,
    });
    docIds.push(doc.id);
  }
  return docIds;
}

async function countDocs(url: string): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(sourceDocument)
    .where(sql`${sourceDocument.externalId} = ${url}`);
  return row?.count ?? 0;
}

describe("deleteCrawledPageCommand", () => {
  it("deletes one page (and its chunks) and leaves siblings untouched", async () => {
    const { slug } = await bootstrapCollection("page-del");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://example.com",
      crawlType: "crawl",
      depth: 1,
    });
    const victimUrl = "https://example.com/person-sida";
    const siblingUrl = "https://example.com/annan-sida";
    const [victimDocId] = await seedPage(source.id, victimUrl, "page mentioning a person");
    await seedPage(source.id, siblingUrl, "unrelated page");

    const result = await deleteCrawledPageCommand(ctx("admin"), {
      sourceId: source.id,
      url: victimUrl,
      excludeFromFutureCrawls: true,
    });
    expect(result.kind).toBe("deleted");
    if (result.kind !== "deleted") throw new Error("unreachable");
    expect(result.deleted).toBe(1);
    expect(result.excludePatternAdded).toBe("/person-sida");

    await expect(countDocs(victimUrl)).resolves.toBe(0);
    await expect(countDocs(siblingUrl)).resolves.toBe(1);

    // Chunks cascaded with the document.
    const [chunkCount] = await db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(chunk)
      .where(sql`${chunk.sourceDocumentId} = ${victimDocId}::uuid`);
    expect(chunkCount?.count).toBe(0);

    // The stored pattern actually matches the deleted URL.
    const [row] = await db
      .select({ excludeUrlPatterns: crawlSource.excludeUrlPatterns })
      .from(crawlSource)
      .where(sql`${crawlSource.id} = ${source.id}::uuid`);
    expect(row?.excludeUrlPatterns).toContain("/person-sida");
    expect(isExcludedCrawlUrl(victimUrl, row?.excludeUrlPatterns)).toBe(true);
    expect(isExcludedCrawlUrl(siblingUrl, row?.excludeUrlPatterns)).toBe(false);
  });

  it("deletes the page from every linked collection", async () => {
    const { slug: slugA } = await bootstrapCollection("page-del-a");
    const { slug: slugB } = await bootstrapCollection("page-del-b");
    const { source } = await createCrawlSourceForCollection(slugA, {
      url: "https://example.com",
      crawlType: "crawl",
      depth: 1,
    });
    await linkExistingCrawlSourceToCollection(slugB, source.id);
    const url = "https://example.com/delad-sida";
    await seedPage(source.id, url, "page in two collections");

    const result = await deleteCrawledPageCommand(ctx("admin"), {
      sourceId: source.id,
      url,
      excludeFromFutureCrawls: true,
    });
    expect(result.kind).toBe("deleted");
    if (result.kind !== "deleted") throw new Error("unreachable");
    expect(result.deleted).toBe(2);
    expect(result.collectionIds).toHaveLength(2);
    await expect(countDocs(url)).resolves.toBe(0);
  });

  it("leaves exclude patterns untouched when excludeFromFutureCrawls is false", async () => {
    const { slug } = await bootstrapCollection("page-del-noexcl");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://example.com",
      crawlType: "crawl",
      depth: 1,
    });
    const url = "https://example.com/tillfallig";
    await seedPage(source.id, url, "page");

    const result = await deleteCrawledPageCommand(ctx("admin"), {
      sourceId: source.id,
      url,
      excludeFromFutureCrawls: false,
    });
    expect(result.kind).toBe("deleted");
    if (result.kind !== "deleted") throw new Error("unreachable");
    expect(result.excludePatternAdded).toBeNull();

    const [row] = await db
      .select({ excludeUrlPatterns: crawlSource.excludeUrlPatterns })
      .from(crawlSource)
      .where(sql`${crawlSource.id} = ${source.id}::uuid`);
    expect(row?.excludeUrlPatterns).toEqual([]);
  });

  it("lands one admin.crawl_page.delete audit row", async () => {
    const { slug } = await bootstrapCollection("page-del-audit");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://example.com",
      crawlType: "crawl",
      depth: 1,
    });
    const url = "https://example.com/granskad";
    await seedPage(source.id, url, "page");

    await deleteCrawledPageCommand(ctx("admin"), {
      sourceId: source.id,
      url,
      excludeFromFutureCrawls: true,
    });

    const rows = await db
      .select()
      .from(auditLog)
      .where(sql`action = 'admin.crawl_page.delete'`);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.result).toBe("ok");
    expect(rows[0]?.params).toMatchObject({ sourceId: source.id, url });
  });

  it("throws on an unknown page and audits the failure", async () => {
    const { slug } = await bootstrapCollection("page-del-missing");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://example.com",
      crawlType: "crawl",
      depth: 1,
    });

    await expect(
      deleteCrawledPageCommand(ctx("admin"), {
        sourceId: source.id,
        url: "https://example.com/finns-inte",
        excludeFromFutureCrawls: true,
      }),
    ).rejects.toThrow("Page not found");

    const rows = await db
      .select()
      .from(auditLog)
      .where(sql`action = 'admin.crawl_page.delete'`);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.result).toBe("error");
  });

  it("denies a viewer", async () => {
    const { slug } = await bootstrapCollection("page-del-rbac");
    const { source } = await createCrawlSourceForCollection(slug, {
      url: "https://example.com",
      crawlType: "crawl",
      depth: 1,
    });

    // The command resolves the source's collections (async) before the authz
    // guard, so a denial now rejects rather than throwing synchronously.
    await expect(
      deleteCrawledPageCommand(ctx("viewer"), {
        sourceId: source.id,
        url: "https://example.com/sida",
        excludeFromFutureCrawls: true,
      }),
    ).rejects.toBeInstanceOf(AuthzError);
  });
});

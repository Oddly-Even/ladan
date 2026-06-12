/**
 * `get_lineage` — trace a chunk / document / URL back to its provenance chain:
 * owning document, collection, data source, crawl source, the crawl run that
 * last saw it, and the per-URL fetch history.
 *
 * Behaviour is asserted against the exported `getLineage()` query (document /
 * chunk / url anchors, crawl chain, history ordering, cross-collection scoping,
 * uploaded-file branch, not-found) plus one in-process MCP roundtrip pinning
 * the wire schema (golden) and the found/not-found envelope.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createCrawlSourceForCollection } from "@/lib/sources/crawl-sources";
import {
  chunk,
  crawlRun,
  crawlRunPage,
  dataSource,
  sourceDocument,
  uploadedFile,
} from "@/lib/db/schema";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { getLineage } from "@/lib/mcp/tools/get-lineage";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the `knowledge` template.
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, provider_credential, crawl_source, crawl_run, crawl_run_page, data_source, source_document, uploaded_file, chunk RESTART IDENTITY CASCADE`,
  );
});

type SeededCollection = {
  collectionId: string;
  collectionSlug: string;
  dataSourceId: string;
  crawlSourceId: string;
  embeddingModelId: string;
};

async function seedCollection(slug: string): Promise<SeededCollection> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  const collection = await createCollection({
    slug,
    name: `Test ${slug}`,
    embeddingModelId: model.id,
  });
  const { source } = await createCrawlSourceForCollection(collection.slug, {
    url: `https://${slug}.example.test/`,
    crawlType: "crawl",
    depth: 0,
  });
  const [ds] = await db
    .select({ id: dataSource.id })
    .from(dataSource)
    .where(sql`${dataSource.crawlSourceId} = ${source.id}::uuid`)
    .limit(1);
  if (!ds) throw new Error("expected web data_source");
  return {
    collectionId: collection.id,
    collectionSlug: collection.slug,
    dataSourceId: ds.id,
    crawlSourceId: source.id,
    embeddingModelId: model.id,
  };
}

/**
 * Seed the full crawl provenance chain: two crawl runs, a crawled web page last
 * seen by the second run, one chunk, and a per-URL event row in each run
 * (indexed first, unchanged on the refresh).
 */
async function seedCrawledPage(c: SeededCollection, url: string) {
  const [run1] = await db
    .insert(crawlRun)
    .values({
      crawlSourceId: c.crawlSourceId,
      status: "completed",
      pagesCount: 1,
      startedAt: new Date("2026-03-01T10:00:00Z"),
      finishedAt: new Date("2026-03-01T10:05:00Z"),
    })
    .returning({ id: crawlRun.id });
  const [run2] = await db
    .insert(crawlRun)
    .values({
      crawlSourceId: c.crawlSourceId,
      status: "completed",
      pagesCount: 1,
      startedAt: new Date("2026-03-02T10:00:00Z"),
      finishedAt: new Date("2026-03-02T10:04:00Z"),
    })
    .returning({ id: crawlRun.id });

  const [doc] = await db
    .insert(sourceDocument)
    .values({
      collectionId: c.collectionId,
      dataSourceId: c.dataSourceId,
      kind: "web_page",
      externalId: url,
      title: "Crawled page",
      uri: url,
      mimeType: "text/html",
      rawText: "Page body.",
      contentHash: Buffer.from("aabbcc", "hex"),
      status: "ready",
      embeddingModelId: c.embeddingModelId,
      fetchedAt: new Date("2026-03-02T10:01:00Z"),
      indexedAt: new Date("2026-03-01T10:02:00Z"),
      lastSeenCrawlRunId: run2!.id,
      lastSeenAt: new Date("2026-03-02T10:01:00Z"),
      effectiveDate: new Date("2026-02-15T00:00:00Z"),
    })
    .returning({ id: sourceDocument.id });

  const [chunkRow] = await db
    .insert(chunk)
    .values({
      sourceDocumentId: doc!.id,
      embeddingModelId: c.embeddingModelId,
      chunkNo: 0,
      text: "Page body.",
    })
    .returning({ id: chunk.id });

  await db.insert(crawlRunPage).values([
    {
      crawlRunId: run1!.id,
      url,
      status: "indexed",
      isNewPage: true,
      sourceDocumentId: doc!.id,
      recordedAt: new Date("2026-03-01T10:01:00Z"),
    },
    {
      crawlRunId: run2!.id,
      url,
      status: "unchanged",
      isNewPage: false,
      sourceDocumentId: doc!.id,
      recordedAt: new Date("2026-03-02T10:01:00Z"),
    },
  ]);

  return { documentId: doc!.id, chunkId: chunkRow!.id, run1Id: run1!.id, run2Id: run2!.id };
}

describe("get_lineage", () => {
  it("walks the full crawl chain for a document id", async () => {
    const c = await seedCollection("gl-doc");
    const url = "https://gl-doc.example.test/page";
    const seeded = await seedCrawledPage(c, url);

    const report = await getLineage({
      collectionIds: [c.collectionId],
      documentId: seeded.documentId,
    });
    expect(report).toBeTruthy();
    expect(report!.document).toMatchObject({
      id: seeded.documentId,
      title: "Crawled page",
      url,
      type: "web_page",
      content_sha256: "aabbcc",
    });
    expect(report!.collection).toMatchObject({ id: c.collectionId, slug: "gl-doc" });
    expect(report!.source).toMatchObject({ id: c.dataSourceId, kind: "web" });
    expect(report!.source!.crawl).toMatchObject({
      id: c.crawlSourceId,
      url: "https://gl-doc.example.test/",
      crawl_type: "crawl",
    });
    expect(report!.last_crawl_run).toMatchObject({ id: seeded.run2Id, status: "completed" });
    // History newest first: the refresh (unchanged) before the first index.
    expect(report!.crawl_history?.map((e) => e.status)).toEqual(["unchanged", "indexed"]);
    expect(report!.crawl_history?.[1]).toMatchObject({
      crawl_run_id: seeded.run1Id,
      is_new_page: true,
    });
  });

  it("resolves a chunk id (and a citation URI) to its document lineage", async () => {
    const c = await seedCollection("gl-chunk");
    const seeded = await seedCrawledPage(c, "https://gl-chunk.example.test/page");

    const byId = await getLineage({ collectionIds: [c.collectionId], chunkId: seeded.chunkId });
    expect(byId?.chunk).toMatchObject({ id: seeded.chunkId, chunk_no: 0 });
    expect(byId?.document?.id).toBe(seeded.documentId);

    const byUri = await getLineage({
      collectionIds: [c.collectionId],
      chunkId: `ladan://collection/gl-chunk/document/${seeded.documentId}#chunk-${seeded.chunkId}`,
    });
    expect(byUri?.document?.id).toBe(seeded.documentId);
  });

  it("resolves a URL to its document lineage", async () => {
    const c = await seedCollection("gl-url");
    const url = "https://gl-url.example.test/page";
    const seeded = await seedCrawledPage(c, url);

    const report = await getLineage({ collectionIds: [c.collectionId], url });
    expect(report?.document?.id).toBe(seeded.documentId);
  });

  it("does not leak lineage from collections the server doesn't expose", async () => {
    const exposed = await seedCollection("gl-exposed");
    const other = await seedCollection("gl-other");
    const seeded = await seedCrawledPage(other, "https://gl-other.example.test/secret");

    expect(
      await getLineage({ collectionIds: [exposed.collectionId], documentId: seeded.documentId }),
    ).toBeNull();
    expect(
      await getLineage({ collectionIds: [exposed.collectionId], chunkId: seeded.chunkId }),
    ).toBeNull();
  });

  it("returns upload provenance for an uploaded-file chunk", async () => {
    const c = await seedCollection("gl-file");
    const [file] = await db
      .insert(uploadedFile)
      .values({
        collectionId: c.collectionId,
        name: "report.pdf",
        mimeType: "application/pdf",
        sizeBytes: 1234,
        status: "ready",
        embeddingModelId: c.embeddingModelId,
        storageKey: "test/report.pdf",
        contentHash: Buffer.from("ddeeff", "hex"),
        processedAt: new Date("2026-03-03T08:00:00Z"),
      })
      .returning({ id: uploadedFile.id });
    const [chunkRow] = await db
      .insert(chunk)
      .values({
        uploadedFileId: file!.id,
        embeddingModelId: c.embeddingModelId,
        chunkNo: 0,
        text: "Report body.",
      })
      .returning({ id: chunk.id });

    const report = await getLineage({ collectionIds: [c.collectionId], chunkId: chunkRow!.id });
    expect(report?.file).toMatchObject({
      id: file!.id,
      name: "report.pdf",
      mime_type: "application/pdf",
      size_bytes: 1234,
      content_sha256: "ddeeff",
    });
    expect(report?.document).toBeUndefined();
    expect(report?.crawl_history).toBeUndefined();
  });

  it("returns null for unknown anchors", async () => {
    const c = await seedCollection("gl-missing");
    const nil = "00000000-0000-0000-0000-000000000000";
    expect(await getLineage({ collectionIds: [c.collectionId], documentId: nil })).toBeNull();
    expect(await getLineage({ collectionIds: [c.collectionId], chunkId: nil })).toBeNull();
    expect(
      await getLineage({ collectionIds: [c.collectionId], url: "https://nope.example.test/" }),
    ).toBeNull();
  });

  it("tools/list pins the golden schema; tools/call returns the found/not-found envelope", async () => {
    const c = await seedCollection("gl-wire");
    const seeded = await seedCrawledPage(c, "https://gl-wire.example.test/page");

    const server = await createMcpServerFromTemplate({
      slug: "gl-server",
      name: "Lineage server",
      templateId: "knowledge",
      parameterValues: { collections: [c.collectionSlug], enable_get_lineage: true },
    });

    const instance = await createMcpServerInstance({
      mcpServerId: server.id,
      ctx: {
        mcpServerId: server.id,
        mcpServerSlug: "gl-server",
        publicBaseUrl: "http://localhost:3001",
        caller: null,
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await instance.connect(serverTransport);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(clientTransport);

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "get_lineage");
    expect(tool).toBeTruthy();
    await expect(JSON.stringify(tool, null, 2)).toMatchFileSnapshot("./golden/get_lineage.json");

    const res = (await client.callTool({
      name: "get_lineage",
      arguments: { chunk_id: seeded.chunkId },
    })) as {
      content: { type: string; text?: string }[];
      structuredContent?: Record<string, unknown>;
    };
    const payload = res.structuredContent;
    if (!payload) throw new Error("expected structuredContent");
    expect(payload.found).toBe(true);
    expect((payload.document as { id: string }).id).toBe(seeded.documentId);
    expect((payload.chunk as { id: string }).id).toBe(seeded.chunkId);
    // The text channel renders one readable section per provenance level.
    const text = res.content[0]!.text!;
    expect(text).toContain("document:");
    expect(text).toContain("collection:");
    expect(text).not.toContain('"found"');

    const missing = (await client.callTool({
      name: "get_lineage",
      arguments: { document_id: "00000000-0000-0000-0000-000000000000" },
    })) as {
      content: { type: string; text?: string }[];
      structuredContent?: Record<string, unknown>;
    };
    expect(missing.structuredContent).toEqual({ found: false });
    expect(missing.content[0]!.text!).toContain("No lineage found");

    // Zero anchors and two anchors are both input errors.
    const none = (await client.callTool({ name: "get_lineage", arguments: {} })) as {
      isError?: boolean;
    };
    expect(none.isError).toBe(true);
    const both = (await client.callTool({
      name: "get_lineage",
      arguments: { chunk_id: seeded.chunkId, url: "https://gl-wire.example.test/page" },
    })) as { isError?: boolean };
    expect(both.isError).toBe(true);

    await client.close();
  });
});

/**
 * `expand_context` — resolve a search hit (by chunk id or citation URI) to its
 * neighboring chunks in the same document, in document order, scoped to the
 * server's Collections.
 *
 * Behaviour is asserted against the exported `expandContext()` query (window,
 * document order, cross-collection scoping, not-found, citation-URI parsing)
 * plus one in-process MCP roundtrip pinning the wire schema (golden) and
 * confirming the resource blocks carry the same `_meta.ladan.*` citation
 * metadata a search hit would.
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
import { chunk, dataSource, sourceDocument } from "@/lib/db/schema";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { addToolToMcpServer, createMcpServer } from "@/lib/mcp/mcp-servers";
import {
  EXPAND_CONTEXT_KIND,
  chunkIdFromCitationUri,
  expandContext,
} from "@/lib/mcp/tools/expand-context";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, provider_credential, crawl_source, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
  );
});

type SeededCollection = {
  collectionId: string;
  collectionSlug: string;
  dataSourceId: string;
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
    url: "https://example.test/",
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
    embeddingModelId: model.id,
  };
}

/**
 * Seed a `push`-kind document (→ `sourceType: "document"`, so hits carry a
 * `ladan://…#chunk-…` citation URI and `_meta.ladan.chunkId`, the canonical
 * expand_context case) plus `chunkCount` ordered chunks. Returns the ordered
 * chunk ids so a test can pick the anchor.
 */
async function seedDocWithChunks(
  c: SeededCollection,
  opts: { externalId: string; title: string; chunkCount: number },
): Promise<{ documentId: string; chunkIds: string[] }> {
  const [doc] = await db
    .insert(sourceDocument)
    .values({
      collectionId: c.collectionId,
      dataSourceId: c.dataSourceId,
      kind: "push",
      externalId: opts.externalId,
      title: opts.title,
      mimeType: "text/markdown",
      rawText: "irrelevant — expand_context reads chunk rows",
      contentHash: Buffer.from(opts.externalId),
      status: "ready",
      embeddingModelId: c.embeddingModelId,
      effectiveDate: new Date("2026-02-15Z"),
    })
    .returning({ id: sourceDocument.id });
  const documentId = doc!.id;

  const chunkIds: string[] = [];
  for (let i = 0; i < opts.chunkCount; i++) {
    const [row] = await db
      .insert(chunk)
      .values({
        sourceDocumentId: documentId,
        embeddingModelId: c.embeddingModelId,
        chunkNo: i,
        text: `Chunk ${i} of ${opts.title}.`,
      })
      .returning({ id: chunk.id });
    chunkIds.push(row!.id);
  }
  return { documentId, chunkIds };
}

describe("expand_context", () => {
  it("returns the chunks within the window, in document order", async () => {
    const c = await seedCollection("ec-window");
    const { chunkIds } = await seedDocWithChunks(c, {
      externalId: "doc",
      title: "Doc",
      chunkCount: 5,
    });

    const hits = await expandContext({
      collectionIds: [c.collectionId],
      chunkId: chunkIds[2]!,
      window: 1,
    });
    expect(hits.map((h) => h.chunkId)).toEqual([chunkIds[1], chunkIds[2], chunkIds[3]]);
    expect(hits.map((h) => h.text)).toEqual([
      "Chunk 1 of Doc.",
      "Chunk 2 of Doc.",
      "Chunk 3 of Doc.",
    ]);
  });

  it("clamps the window at the document edges", async () => {
    const c = await seedCollection("ec-edge");
    const { chunkIds } = await seedDocWithChunks(c, {
      externalId: "doc",
      title: "Doc",
      chunkCount: 3,
    });

    // Anchor at chunk 0 with window 2 → only chunks 0,1,2 exist (no negatives).
    const hits = await expandContext({
      collectionIds: [c.collectionId],
      chunkId: chunkIds[0]!,
      window: 2,
    });
    expect(hits.map((h) => h.chunkId)).toEqual([chunkIds[0], chunkIds[1], chunkIds[2]]);
  });

  it("window=0 returns only the anchor chunk", async () => {
    const c = await seedCollection("ec-zero");
    const { chunkIds } = await seedDocWithChunks(c, {
      externalId: "doc",
      title: "Doc",
      chunkCount: 3,
    });

    const hits = await expandContext({
      collectionIds: [c.collectionId],
      chunkId: chunkIds[1]!,
      window: 0,
    });
    expect(hits.map((h) => h.chunkId)).toEqual([chunkIds[1]]);
  });

  it("does not leak chunks from collections the server doesn't expose", async () => {
    const exposed = await seedCollection("ec-exposed");
    const other = await seedCollection("ec-other");
    const { chunkIds } = await seedDocWithChunks(other, {
      externalId: "secret",
      title: "Secret",
      chunkCount: 3,
    });

    const hits = await expandContext({
      collectionIds: [exposed.collectionId],
      chunkId: chunkIds[1]!,
      window: 1,
    });
    expect(hits).toEqual([]);
  });

  it("returns [] for an unknown chunk id", async () => {
    const c = await seedCollection("ec-missing");
    const hits = await expandContext({
      collectionIds: [c.collectionId],
      chunkId: "00000000-0000-0000-0000-000000000000",
      window: 1,
    });
    expect(hits).toEqual([]);
  });

  it("parses the chunk id out of a ladan:// citation URI", () => {
    const id = "11111111-2222-3333-4444-555555555555";
    expect(chunkIdFromCitationUri(`ladan://collection/foo/document/abc#chunk-${id}`)).toBe(id);
    expect(chunkIdFromCitationUri("https://example.test/page")).toBeNull();
  });

  it("tools/list pins the golden schema; tools/call returns ordered chunks with citation metadata", async () => {
    const c = await seedCollection("ec-wire");
    const { chunkIds } = await seedDocWithChunks(c, {
      externalId: "doc",
      title: "Wire",
      chunkCount: 4,
    });

    const server = await createMcpServer({ slug: "ec-server", name: "Expand server" });
    await addToolToMcpServer({
      mcpServerId: server.id,
      toolKind: EXPAND_CONTEXT_KIND,
      toolName: "expand_context",
      config: { collectionIds: [c.collectionId] },
    });

    const instance = await createMcpServerInstance({
      mcpServerId: server.id,
      ctx: {
        mcpServerId: server.id,
        mcpServerSlug: "ec-server",
        publicBaseUrl: "http://localhost:3001",
        caller: null,
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await instance.connect(serverTransport);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(clientTransport);

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "expand_context");
    expect(tool).toBeTruthy();
    await expect(JSON.stringify(tool, null, 2)).toMatchFileSnapshot("./golden/expand_context.json");

    const res = (await client.callTool({
      name: "expand_context",
      arguments: { chunk_id: chunkIds[1], window: 1 },
    })) as {
      content: {
        type: string;
        resource?: { uri: string; text: string; _meta?: Record<string, unknown> };
      }[];
    };
    const resources = res.content.filter((b) => b.type === "resource");
    expect(resources).toHaveLength(3);
    // Document order preserved; each resource carries the chunk's citation id.
    expect(resources.map((r) => r.resource?._meta?.["ladan.chunkId"])).toEqual([
      chunkIds[0],
      chunkIds[1],
      chunkIds[2],
    ]);
    expect(resources[0]?.resource?.uri).toBe(
      `ladan://collection/ec-wire/document/${await documentIdFor(chunkIds[0]!)}#chunk-${chunkIds[0]}`,
    );

    // Neither chunk_id nor a uri with a #chunk anchor → an error result.
    const bad = (await client.callTool({ name: "expand_context", arguments: {} })) as {
      isError?: boolean;
    };
    expect(bad.isError).toBe(true);

    await client.close();
  });
});

/** Look up a chunk's owning source_document id (for asserting the citation URI). */
async function documentIdFor(chunkId: string): Promise<string> {
  const [row] = await db
    .select({ id: chunk.sourceDocumentId })
    .from(chunk)
    .where(sql`${chunk.id} = ${chunkId}::uuid`)
    .limit(1);
  if (!row?.id) throw new Error("expected a source_document-backed chunk");
  return row.id;
}

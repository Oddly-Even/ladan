/**
 * `get_document` — fetch one document's full text by exact id or URL, scoped to
 * the server's Collections.
 *
 * Behaviour is asserted against the exported `getDocument()` query (by-id,
 * by-url, cross-collection scoping, not-found, truncation) plus one in-process
 * MCP roundtrip to pin the wire schema (golden) and confirm the structured-JSON
 * payload and the one-of-`document_id`/`url` validation.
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
import { dataSource, sourceDocument } from "@/lib/db/schema";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { getDocument, type DocumentDetail } from "@/lib/mcp/tools/get-document";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the `knowledge` template.
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, provider_credential, crawl_source, data_source, source_document RESTART IDENTITY CASCADE`,
  );
});

type SeededCollection = { collectionId: string; dataSourceId: string; embeddingModelId: string };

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
  return { collectionId: collection.id, dataSourceId: ds.id, embeddingModelId: model.id };
}

async function seedDoc(
  c: SeededCollection,
  opts: { externalId: string; title: string; rawText: string },
): Promise<{ id: string; url: string }> {
  const url = `https://example.test/${opts.externalId}`;
  const [row] = await db
    .insert(sourceDocument)
    .values({
      collectionId: c.collectionId,
      dataSourceId: c.dataSourceId,
      kind: "web_page",
      externalId: opts.externalId,
      title: opts.title,
      uri: url,
      mimeType: "text/html",
      rawText: opts.rawText,
      contentHash: Buffer.from(opts.externalId),
      status: "ready",
      embeddingModelId: c.embeddingModelId,
      effectiveDate: new Date("2026-02-15Z"),
    })
    .returning({ id: sourceDocument.id });
  return { id: row!.id, url };
}

describe("get_document", () => {
  it("fetches a document's full text and metadata by id", async () => {
    const c = await seedCollection("get-by-id");
    const { id } = await seedDoc(c, {
      externalId: "doc",
      title: "Full document",
      rawText: "Hela dokumentets text står här.",
    });

    const doc = await getDocument({ collectionIds: [c.collectionId], documentId: id });
    expect(doc?.title).toBe("Full document");
    expect(doc?.text).toBe("Hela dokumentets text står här.");
    expect(doc?.type).toBe("web_page");
    expect(doc?.truncated).toBe(false);
    expect(doc?.effective_date?.slice(0, 10)).toBe("2026-02-15");
  });

  it("fetches the same document by url", async () => {
    const c = await seedCollection("get-by-url");
    const { url } = await seedDoc(c, {
      externalId: "doc",
      title: "By URL",
      rawText: "Text.",
    });

    const doc = await getDocument({ collectionIds: [c.collectionId], url });
    expect(doc?.title).toBe("By URL");
    expect(doc?.url).toBe(url);
  });

  it("does not leak documents from collections the server doesn't expose", async () => {
    const exposed = await seedCollection("get-exposed");
    const other = await seedCollection("get-other");
    const { id } = await seedDoc(other, {
      externalId: "secret",
      title: "Secret",
      rawText: "Should not be returned.",
    });

    const doc = await getDocument({ collectionIds: [exposed.collectionId], documentId: id });
    expect(doc).toBeNull();
  });

  it("returns null for an unknown id", async () => {
    const c = await seedCollection("get-missing");
    const doc = await getDocument({
      collectionIds: [c.collectionId],
      documentId: "00000000-0000-0000-0000-000000000000",
    });
    expect(doc).toBeNull();
  });

  it("truncates text past the ceiling and flags it", async () => {
    const c = await seedCollection("get-trunc");
    const big = "x".repeat(40_000);
    const { id } = await seedDoc(c, { externalId: "big", title: "Big", rawText: big });

    const doc = await getDocument({ collectionIds: [c.collectionId], documentId: id });
    expect(doc?.truncated).toBe(true);
    expect(doc?.text.length).toBeLessThan(big.length);
    expect(doc?.text.endsWith("[...truncated]")).toBe(true);
  });

  it("tools/list pins the golden schema; tools/call returns the document and validates one-of args", async () => {
    const c = await seedCollection("get-wire");
    const { id } = await seedDoc(c, {
      externalId: "doc",
      title: "Wire doc",
      rawText: "Wire body.",
    });

    const server = await createMcpServerFromTemplate({
      slug: "get-server",
      name: "Get server",
      templateId: "knowledge",
      parameterValues: { collections: ["get-wire"], enable_get_document: true },
    });

    const instance = await createMcpServerInstance({
      mcpServerId: server.id,
      ctx: {
        mcpServerId: server.id,
        mcpServerSlug: "get-server",
        publicBaseUrl: "http://localhost:3001",
        caller: null,
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await instance.connect(serverTransport);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(clientTransport);

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "get_document");
    expect(tool).toBeTruthy();
    await expect(JSON.stringify(tool, null, 2)).toMatchFileSnapshot("./golden/get_document.json");

    const ok = (await client.callTool({
      name: "get_document",
      arguments: { document_id: id },
    })) as {
      content: { type: string; text?: string }[];
      structuredContent?: { found: boolean; document?: DocumentDetail };
    };
    const parsed = ok.structuredContent;
    if (!parsed) throw new Error("expected structuredContent");
    expect(parsed.found).toBe(true);
    expect(parsed.document?.title).toBe("Wire doc");
    expect(parsed.document?.text).toBe("Wire body.");
    // The text channel is a readable header + the raw document text, not JSON.
    const okText = ok.content.find((b) => b.type === "text")?.text ?? "";
    expect(okText).toContain("# Wire doc");
    expect(okText).toContain("Wire body.");

    // Neither argument → an error result (the handler throws).
    const bad = (await client.callTool({ name: "get_document", arguments: {} })) as {
      isError?: boolean;
    };
    expect(bad.isError).toBe(true);

    await client.close();
  });
});

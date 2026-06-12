/**
 * `browse_documents` — metadata enumeration / navigation over a Collection.
 *
 * Behaviour is asserted directly against the exported `browseDocuments()` query
 * (full-text `query`, `title_contains`, date bounds, type ceiling/filter,
 * `total_count` over the whole set, limit/offset paging), with one in-process
 * MCP roundtrip to pin the wire schema (golden) and confirm the structured-JSON
 * payload.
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
import { pathTextOf } from "@/lib/data-sources/documents";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import {
  browseDocuments,
  intersectTypes,
  type BrowseDocumentRecord,
} from "@/lib/mcp/tools/browse-documents";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the `knowledge` template.
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, provider_credential, crawl_source, data_source, source_document, chunk RESTART IDENTITY CASCADE`,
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

/** Insert one source_document plus optional chunk rows (for the FTS `query` path). */
async function seedDoc(
  c: SeededCollection,
  opts: {
    externalId: string;
    title: string;
    kind?: "web_page" | "e_service" | "file" | "manual_upload" | "push";
    effectiveDate: Date;
    rawText?: string;
    chunks?: string[];
    path?: string[];
  },
): Promise<string> {
  const url = `https://example.test/${opts.externalId}`;
  const [row] = await db
    .insert(sourceDocument)
    .values({
      collectionId: c.collectionId,
      dataSourceId: c.dataSourceId,
      kind: opts.kind ?? "web_page",
      externalId: opts.externalId,
      title: opts.title,
      uri: url,
      path: opts.path ?? null,
      pathText: opts.path ? pathTextOf(opts.path) : null,
      mimeType: "text/html",
      rawText: opts.rawText ?? opts.title,
      contentHash: Buffer.from(opts.externalId),
      status: "ready",
      embeddingModelId: c.embeddingModelId,
      createdAt: opts.effectiveDate,
      updatedAt: opts.effectiveDate,
      indexedAt: opts.effectiveDate,
      effectiveDate: opts.effectiveDate,
    })
    .returning({ id: sourceDocument.id });
  const documentId = row!.id;
  const texts = opts.chunks ?? [opts.rawText ?? opts.title];
  await db.insert(chunk).values(
    texts.map((text, i) => ({
      sourceDocumentId: documentId,
      embeddingModelId: c.embeddingModelId,
      chunkNo: i,
      text,
    })),
  );
  return documentId;
}

describe("browse_documents", () => {
  it("lists every ready document, newest content first, with the full total_count", async () => {
    const c = await seedCollection("browse-all");
    await seedDoc(c, { externalId: "a", title: "Alpha", effectiveDate: new Date("2026-01-01Z") });
    await seedDoc(c, { externalId: "b", title: "Beta", effectiveDate: new Date("2026-03-01Z") });
    await seedDoc(c, { externalId: "g", title: "Gamma", effectiveDate: new Date("2026-02-01Z") });

    const res = await browseDocuments({
      collectionIds: [c.collectionId],
      types: undefined,
      limit: 20,
      offset: 0,
    });
    expect(res.total_count).toBe(3);
    expect(res.has_more).toBe(false);
    expect(res.documents.map((d) => d.title)).toEqual(["Beta", "Gamma", "Alpha"]);
  });

  it("query is a Swedish full-text match; total_count counts every matching document", async () => {
    const c = await seedCollection("browse-fts");
    await seedDoc(c, {
      externalId: "gdpr-1",
      title: "Dataskydd",
      effectiveDate: new Date("2026-01-01Z"),
      chunks: ["Vi behandlar personuppgifter enligt GDPR.", "Andra stycket utan nyckelordet."],
    });
    await seedDoc(c, {
      externalId: "gdpr-2",
      title: "Integritet",
      effectiveDate: new Date("2026-02-01Z"),
      chunks: ["GDPR styr hanteringen."],
    });
    await seedDoc(c, {
      externalId: "snow",
      title: "Snöröjning",
      effectiveDate: new Date("2026-03-01Z"),
      chunks: ["Information om snöröjning och halkbekämpning."],
    });

    const res = await browseDocuments({
      collectionIds: [c.collectionId],
      types: undefined,
      query: "GDPR",
      limit: 20,
      offset: 0,
    });
    // Two documents mention GDPR; the multi-chunk doc is counted once.
    expect(res.total_count).toBe(2);
    expect(res.documents.map((d) => d.title).sort()).toEqual(["Dataskydd", "Integritet"]);
  });

  it("title_contains is a case-insensitive substring filter", async () => {
    const c = await seedCollection("browse-title");
    await seedDoc(c, {
      externalId: "1",
      title: "Bygglov ansökan",
      effectiveDate: new Date("2026-01-01Z"),
    });
    await seedDoc(c, {
      externalId: "2",
      title: "Förskoleplats",
      effectiveDate: new Date("2026-02-01Z"),
    });

    const res = await browseDocuments({
      collectionIds: [c.collectionId],
      types: undefined,
      titleContains: "BYGGLOV",
      limit: 20,
      offset: 0,
    });
    expect(res.documents.map((d) => d.title)).toEqual(["Bygglov ansökan"]);
  });

  it("date_from / date_to bound the content date", async () => {
    const c = await seedCollection("browse-dates");
    await seedDoc(c, { externalId: "old", title: "Old", effectiveDate: new Date("2025-06-01Z") });
    await seedDoc(c, { externalId: "mid", title: "Mid", effectiveDate: new Date("2026-02-15Z") });
    await seedDoc(c, { externalId: "new", title: "New", effectiveDate: new Date("2026-09-01Z") });

    const res = await browseDocuments({
      collectionIds: [c.collectionId],
      types: undefined,
      dateFrom: "2026-01-01",
      dateTo: "2026-06-01",
      limit: 20,
      offset: 0,
    });
    expect(res.documents.map((d) => d.title)).toEqual(["Mid"]);
  });

  it("the type filter maps PageType → source_document.kind (file spans uploads)", async () => {
    const c = await seedCollection("browse-types");
    await seedDoc(c, {
      externalId: "page",
      title: "Web page",
      kind: "web_page",
      effectiveDate: new Date("2026-01-01Z"),
    });
    await seedDoc(c, {
      externalId: "upload",
      title: "Uploaded file",
      kind: "manual_upload",
      effectiveDate: new Date("2026-02-01Z"),
    });

    const onlyFiles = await browseDocuments({
      collectionIds: [c.collectionId],
      types: ["file"],
      limit: 20,
      offset: 0,
    });
    expect(onlyFiles.documents.map((d) => d.title)).toEqual(["Uploaded file"]);
    expect(onlyFiles.documents[0]?.type).toBe("file");
  });

  it("limit + offset page through the matching set; has_more flags a tail", async () => {
    const c = await seedCollection("browse-page");
    for (let i = 0; i < 5; i++) {
      await seedDoc(c, {
        externalId: `d${i}`,
        title: `Doc ${i}`,
        effectiveDate: new Date(Date.UTC(2026, 0, i + 1)),
      });
    }

    const first = await browseDocuments({
      collectionIds: [c.collectionId],
      types: undefined,
      limit: 2,
      offset: 0,
    });
    expect(first.total_count).toBe(5);
    expect(first.has_more).toBe(true);
    expect(first.documents.map((d) => d.title)).toEqual(["Doc 4", "Doc 3"]);

    const last = await browseDocuments({
      collectionIds: [c.collectionId],
      types: undefined,
      limit: 2,
      offset: 4,
    });
    expect(last.has_more).toBe(false);
    expect(last.documents.map((d) => d.title)).toEqual(["Doc 0"]);
  });

  it("navigates the folder tree: child folders with recursive counts + subtree docs", async () => {
    const c = await seedCollection("browse-tree");
    const d = (n: number) => new Date(Date.UTC(2026, 0, n));
    await seedDoc(c, { externalId: "root", title: "Readme", effectiveDate: d(1) });
    await seedDoc(c, {
      externalId: "hr-a",
      title: "HR onboarding",
      kind: "push",
      path: ["Shared", "HR"],
      effectiveDate: d(2),
    });
    await seedDoc(c, {
      externalId: "hr-b",
      title: "HR benefits",
      kind: "push",
      path: ["Shared", "HR", "Benefits"],
      effectiveDate: d(3),
    });
    await seedDoc(c, {
      externalId: "fin-a",
      title: "Finance budget",
      kind: "push",
      path: ["Shared", "Finance"],
      effectiveDate: d(4),
    });

    // Root browse: top-level folder is "Shared" (recursive count = 3 placed docs),
    // and the path-less "Readme" is listed as a document.
    const root = await browseDocuments({
      collectionIds: [c.collectionId],
      types: undefined,
      limit: 20,
      offset: 0,
    });
    expect(root.folders).toEqual([{ name: "Shared", path: ["Shared"], doc_count: 3 }]);
    expect(root.total_count).toBe(4);

    // Drill into Shared → child folders Finance (1) and HR (2), sorted by name.
    const shared = await browseDocuments({
      collectionIds: [c.collectionId],
      types: undefined,
      pathPrefix: ["Shared"],
      limit: 20,
      offset: 0,
    });
    expect(shared.folders).toEqual([
      { name: "Finance", path: ["Shared", "Finance"], doc_count: 1 },
      { name: "HR", path: ["Shared", "HR"], doc_count: 2 },
    ]);
    expect(shared.total_count).toBe(3); // every doc in the Shared subtree

    // Drill into Shared/HR → child folder Benefits (1); the HR-direct doc is listed.
    const hr = await browseDocuments({
      collectionIds: [c.collectionId],
      types: undefined,
      pathPrefix: ["Shared", "HR"],
      limit: 20,
      offset: 0,
    });
    expect(hr.folders).toEqual([
      { name: "Benefits", path: ["Shared", "HR", "Benefits"], doc_count: 1 },
    ]);
    expect(hr.documents.map((doc) => doc.title).sort()).toEqual(["HR benefits", "HR onboarding"]);
    expect(hr.documents.find((doc) => doc.title === "HR benefits")?.folder_path).toEqual([
      "Shared",
      "HR",
      "Benefits",
    ]);
  });

  it("intersectTypes narrows the caller request within the operator ceiling", () => {
    expect(intersectTypes(undefined, undefined)).toBeUndefined();
    expect(intersectTypes(["web_page", "file"], undefined)).toEqual(["web_page", "file"]);
    expect(intersectTypes(undefined, ["file"])).toEqual(["file"]);
    expect(intersectTypes(["web_page", "file"], ["file"])).toEqual(["file"]);
    // A request fully outside the ceiling → the "none" sentinel (empty result).
    expect(intersectTypes(["web_page"], ["e_service"])).toBe("none");
  });

  it("tools/list pins the golden schema and tools/call returns structured JSON", async () => {
    const c = await seedCollection("browse-wire");
    await seedDoc(c, { externalId: "a", title: "Alpha", effectiveDate: new Date("2026-01-01Z") });
    await seedDoc(c, { externalId: "b", title: "Beta", effectiveDate: new Date("2026-02-01Z") });

    const server = await createMcpServerFromTemplate({
      slug: "browse-server",
      name: "Browse server",
      templateId: "knowledge",
      parameterValues: { collections: ["browse-wire"], enable_browse_documents: true },
    });

    const instance = await createMcpServerInstance({
      mcpServerId: server.id,
      ctx: {
        mcpServerId: server.id,
        mcpServerSlug: "browse-server",
        publicBaseUrl: "http://localhost:3001",
        caller: null,
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await instance.connect(serverTransport);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(clientTransport);

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "browse_documents");
    expect(tool).toBeTruthy();
    await expect(JSON.stringify(tool, null, 2)).toMatchFileSnapshot(
      "./golden/browse_documents.json",
    );

    const result = await client.callTool({ name: "browse_documents", arguments: { limit: 20 } });
    const { content, structuredContent } = result as {
      content: { type: string; text?: string }[];
      structuredContent?: {
        total_count: number;
        has_more: boolean;
        count: number;
        documents: BrowseDocumentRecord[];
      };
    };
    const parsed = structuredContent;
    if (!parsed) throw new Error("expected structuredContent");
    expect(parsed.total_count).toBe(2);
    expect(parsed.has_more).toBe(false);
    expect(parsed.documents.map((d) => d.title)).toEqual(["Beta", "Alpha"]);
    // The text channel is a readable markdown view of the same capped set.
    const text = content.find((b) => b.type === "text")?.text ?? "";
    expect(text).toContain("2 matching documents");
    expect(text).toContain("| title |");
    expect(text).toContain("Beta");

    await client.close();
  });
});

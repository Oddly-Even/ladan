/**
 * `describe_scope` — the assistant's self-description ("what can you help
 * with?").
 *
 * Behaviour is asserted directly against the exported `describeScope()` query
 * (audience metadata pass-through, content-type mix, freshness, empty-space
 * inclusion), with one in-process MCP roundtrip to pin the wire schema
 * (golden) and confirm the knowledge template always emits the tool under its
 * `what_i_can_help_with` wire name.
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
import { dataSource, sourceDocument, uploadedFile } from "@/lib/db/schema";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { describeScope, type KnowledgeSpaceRecord } from "@/lib/mcp/tools/describe-scope";
import { performUpload } from "@/lib/files/upload";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the `knowledge` template.
import "@/mcp-templates";

const DAY = 24 * 60 * 60 * 1000;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, provider_credential, crawl_source, data_source, source_document, uploaded_file, staged_file, chunk RESTART IDENTITY CASCADE`,
  );
});

type SeededCollection = { collectionId: string; dataSourceId: string; embeddingModelId: string };

async function seedCollection(
  slug: string,
  opts: { audienceDescription?: string; exampleQuestions?: string[] } = {},
): Promise<SeededCollection> {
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
    audienceDescription: opts.audienceDescription,
    exampleQuestions: opts.exampleQuestions,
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
  opts: {
    externalId: string;
    kind?: "web_page" | "e_service" | "file" | "manual_upload" | "push";
    status?: "ready" | "pending";
    indexedAt: Date;
  },
): Promise<void> {
  await db.insert(sourceDocument).values({
    collectionId: c.collectionId,
    dataSourceId: c.dataSourceId,
    kind: opts.kind ?? "web_page",
    externalId: opts.externalId,
    title: opts.externalId,
    uri: `https://example.test/${opts.externalId}`,
    mimeType: "text/html",
    rawText: opts.externalId,
    contentHash: Buffer.from(opts.externalId),
    status: opts.status ?? "ready",
    embeddingModelId: c.embeddingModelId,
    createdAt: opts.indexedAt,
    updatedAt: opts.indexedAt,
    indexedAt: opts.indexedAt,
    effectiveDate: opts.indexedAt,
  });
}

/** Seed a ready, collection-owned tabular file — datasets live in uploaded_file, not source_document. */
async function seedDataset(
  c: SeededCollection,
  opts: { name: string; columns: string[]; rowCount: number },
): Promise<void> {
  await db.insert(uploadedFile).values({
    collectionId: c.collectionId,
    name: opts.name,
    mimeType: "text/csv",
    sizeBytes: 1024,
    status: "ready",
    embeddingModelId: c.embeddingModelId,
    storageKey: `datasets/${opts.name}`,
    tabularMetadata: {
      kind: "csv",
      sheets: [
        {
          name: "Sheet1",
          columns: opts.columns.map((name) => ({ name, type: "VARCHAR" })),
          rowCount: opts.rowCount,
          sheetStorageKey: `datasets/${opts.name}/sheet1`,
          sampleRows: [],
        },
      ],
    },
  });
}

describe("describe_scope", () => {
  it("returns audience metadata, content-type mix, and freshness per knowledge space", async () => {
    const c = await seedCollection("scope-rich", {
      audienceDescription: "Svar på frågor om bygglov och detaljplaner.",
      exampleQuestions: ["Vad krävs för bygglov?", "Hur lång är handläggningstiden?"],
    });
    const now = Date.now();
    await seedDoc(c, {
      externalId: "page-1",
      kind: "web_page",
      indexedAt: new Date(now - 5 * DAY),
    });
    await seedDoc(c, {
      externalId: "page-2",
      kind: "web_page",
      indexedAt: new Date(now - 1 * DAY),
    });
    await seedDoc(c, {
      externalId: "upload",
      kind: "manual_upload",
      indexedAt: new Date(now - 2 * DAY),
    });
    // Not ready — must not count.
    await seedDoc(c, {
      externalId: "pending",
      kind: "web_page",
      status: "pending",
      indexedAt: new Date(now - 1 * DAY),
    });

    const [space] = await describeScope([c.collectionId]);
    expect(space?.name).toBe("Test scope-rich");
    expect(space?.description).toBe("Svar på frågor om bygglov och detaljplaner.");
    expect(space?.example_questions).toEqual([
      "Vad krävs för bygglov?",
      "Hur lång är handläggningstiden?",
    ]);
    expect(space?.document_count).toBe(3);
    // manual_upload folds into the `file` PageType.
    expect(space?.content_types).toEqual({ web_page: 2, file: 1 });
    expect(space?.last_updated?.slice(0, 10)).toBe(
      new Date(now - 1 * DAY).toISOString().slice(0, 10),
    );
    expect(space?.datasets).toEqual([]); // prose-only space, no tables
  });

  it("includes empty spaces and spaces without audience metadata", async () => {
    const empty = await seedCollection("scope-empty");
    const spaces = await describeScope([empty.collectionId]);
    expect(spaces).toHaveLength(1);
    expect(spaces[0]?.description).toBeNull();
    expect(spaces[0]?.example_questions).toEqual([]);
    expect(spaces[0]?.document_count).toBe(0);
    expect(spaces[0]?.content_types).toEqual({});
    expect(spaces[0]?.last_updated).toBeNull();
    expect(spaces[0]?.datasets).toEqual([]);
  });

  it("surfaces datasets (name + columns) for a dataset-only space", async () => {
    // A Kolada-style space whose ONLY content is a tabular dataset: zero
    // searchable documents, but the scope answer must still name the table so
    // the assistant doesn't overclaim the whole upstream source.
    const c = await seedCollection("scope-data", {
      audienceDescription: "Statistik från Kolada.",
    });
    await seedDataset(c, {
      name: "Medellivslängd",
      columns: ["år", "kommun", "medellivslängd för män"],
      rowCount: 290,
    });

    const [space] = await describeScope([c.collectionId]);
    expect(space?.document_count).toBe(0);
    expect(space?.content_types).toEqual({});
    expect(space?.datasets).toEqual([
      { name: "Medellivslängd", rows: 290, columns: ["år", "kommun", "medellivslängd för män"] },
    ]);
  });

  it("surfaces each dataset's per-column value coverage from the ingest profile", async () => {
    // A real CSV so the ingest path computes and caches the column profiles
    // describe_scope then reads back (no query of its own).
    const slug = "scope-profile";
    const c = await seedCollection(slug, { audienceDescription: "Kolada." });
    const csv = [
      "municipality,kpi,year,value",
      "Ale,N00945,2024,42.1",
      "Ale,N00945,2023,40.8",
      "Alingsås,N00945,2024,38.5",
      "Borås,N00945,2023,37.9",
    ].join("\n");
    const upload = await performUpload(slug, new File([csv], "kpi.csv", { type: "text/csv" }));
    await processFileIngest(upload.id);

    const [space] = await describeScope([c.collectionId]);
    const dataset = space?.datasets[0];
    expect(dataset?.name).toBe("kpi.csv");
    const byColumn = new Map((dataset?.dimensions ?? []).map((d) => [d.column, d]));
    // Low-cardinality columns enumerate the values the data actually covers.
    expect(byColumn.get("municipality")).toMatchObject({
      values: expect.arrayContaining(["Ale", "Alingsås", "Borås"]),
    });
    expect(byColumn.get("kpi")).toMatchObject({ values: ["N00945"] });
    // A numeric column under the enumerate threshold lists its values (sorted).
    expect(byColumn.get("year")).toMatchObject({ values: ["2023", "2024"] });
  });

  it("only describes the given collections", async () => {
    const a = await seedCollection("scope-a");
    await seedCollection("scope-b");
    const spaces = await describeScope([a.collectionId]);
    expect(spaces.map((s) => s.name)).toEqual(["Test scope-a"]);
  });

  it("the knowledge template always exposes it as what_i_can_help_with (golden + call)", async () => {
    const c = await seedCollection("scope-wire", {
      audienceDescription: "Answers about waste collection.",
      exampleQuestions: ["When is my bin emptied?"],
    });
    await seedDoc(c, { externalId: "page", kind: "web_page", indexedAt: new Date() });

    const server = await createMcpServerFromTemplate({
      slug: "scope-server",
      name: "Scope server",
      templateId: "knowledge",
      parameterValues: { collections: ["scope-wire"] },
    });

    const instance = await createMcpServerInstance({
      mcpServerId: server.id,
      ctx: {
        mcpServerId: server.id,
        mcpServerSlug: "scope-server",
        publicBaseUrl: "http://localhost:3001",
        caller: null,
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await instance.connect(serverTransport);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(clientTransport);

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "what_i_can_help_with");
    expect(tool).toBeTruthy();
    await expect(JSON.stringify(tool, null, 2)).toMatchFileSnapshot("./golden/describe_scope.json");

    // The corpus scope suffix carries the collection's name + audience
    // description into the retrieval tools' wire descriptions — the model's
    // tool-SELECTION signal (scope DATA stays in what_i_can_help_with).
    const search = tools.find((t) => t.name === "search_knowledge");
    expect(search?.description).toContain("Searches the “Test scope-wire” collection.");
    expect(search?.description).toContain("Test scope-wire: Answers about waste collection.");

    const result = (await client.callTool({ name: "what_i_can_help_with", arguments: {} })) as {
      content: { type: string; text?: string }[];
      structuredContent?: { count: number; knowledge_spaces: KnowledgeSpaceRecord[] };
    };
    // The lossless data rides in structuredContent; the text block is the
    // human-facing markdown rendering (never raw JSON — see render-text.ts).
    const parsed = result.structuredContent;
    if (!parsed) throw new Error("expected structuredContent");
    expect(parsed.count).toBe(1);
    expect(parsed.knowledge_spaces[0]?.description).toBe("Answers about waste collection.");
    expect(parsed.knowledge_spaces[0]?.example_questions).toEqual(["When is my bin emptied?"]);
    expect(parsed.knowledge_spaces[0]?.document_count).toBe(1);

    const text = result.content.find((b) => b.type === "text")?.text;
    if (!text) throw new Error("expected a text block");
    expect(() => JSON.parse(text)).toThrow(); // markdown, not a JSON dump
    expect(text).toContain("Test scope-wire");
    expect(text).toContain("When is my bin emptied?");

    await client.close();
  });
});

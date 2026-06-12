/**
 * `list_recent_changes` — the omvärldsbevakning "what's new" feed.
 *
 * Behaviour is asserted directly against the exported `listRecentChanges()`
 * query (window + new/updated/any classification + type ceiling + limit), with
 * one in-process MCP roundtrip to pin the wire schema (golden) and confirm the
 * tool registers and returns its structured-JSON payload.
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
import { listRecentChanges, type RecentChangeRecord } from "@/lib/mcp/tools/list-recent-changes";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the `knowledge` template.
import "@/mcp-templates";

const DAY = 24 * 60 * 60 * 1000;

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

/** Insert one source_document with explicitly controlled timestamps. */
async function seedDoc(
  c: SeededCollection,
  opts: {
    externalId: string;
    title: string;
    kind?: "web_page" | "e_service" | "file" | "manual_upload" | "push";
    createdAt: Date;
    indexedAt: Date;
    effectiveDate?: Date;
  },
): Promise<void> {
  const url = `https://example.test/${opts.externalId}`;
  await db.insert(sourceDocument).values({
    collectionId: c.collectionId,
    dataSourceId: c.dataSourceId,
    kind: opts.kind ?? "web_page",
    externalId: opts.externalId,
    title: opts.title,
    uri: url,
    mimeType: "text/html",
    rawText: opts.title,
    contentHash: Buffer.from(opts.externalId),
    status: "ready",
    embeddingModelId: c.embeddingModelId,
    createdAt: opts.createdAt,
    updatedAt: opts.indexedAt,
    indexedAt: opts.indexedAt,
    effectiveDate: opts.effectiveDate ?? opts.indexedAt,
  });
}

/**
 * Standard fixture: four docs spanning new / updated / out-of-window. Returns
 * the reference `now` the timestamps are anchored to.
 */
async function seedStandardWindow(c: SeededCollection): Promise<void> {
  const now = Date.now();
  // newest, first indexed yesterday → "new"
  await seedDoc(c, {
    externalId: "very-fresh",
    title: "Very fresh",
    createdAt: new Date(now - 1 * DAY),
    indexedAt: new Date(now - 1 * DAY),
  });
  // first indexed two days ago → "new"
  await seedDoc(c, {
    externalId: "fresh-new",
    title: "Fresh new",
    createdAt: new Date(now - 2 * DAY),
    indexedAt: new Date(now - 2 * DAY),
  });
  // created a month ago but re-indexed three days ago → "updated"
  await seedDoc(c, {
    externalId: "old-updated",
    title: "Old updated",
    createdAt: new Date(now - 30 * DAY),
    indexedAt: new Date(now - 3 * DAY),
  });
  // created and last indexed a month ago → outside a 7-day window
  await seedDoc(c, {
    externalId: "stale",
    title: "Stale",
    createdAt: new Date(now - 30 * DAY),
    indexedAt: new Date(now - 30 * DAY),
  });
}

describe("list_recent_changes", () => {
  it("change_type=any returns new + updated within the window, newest change first", async () => {
    const c = await seedCollection("feed-any");
    await seedStandardWindow(c);

    const records = await listRecentChanges({
      collectionIds: [c.collectionId],
      windowDays: 7,
      changeType: "any",
      limit: 20,
    });

    expect(records.map((r) => r.title)).toEqual(["Very fresh", "Fresh new", "Old updated"]);
    expect(records.map((r) => r.change_type)).toEqual(["new", "new", "updated"]);
    // Stale (changed 30 days ago) is excluded by the 7-day window.
    expect(records.some((r) => r.title === "Stale")).toBe(false);
  });

  it("change_type=new returns only documents first indexed within the window", async () => {
    const c = await seedCollection("feed-new");
    await seedStandardWindow(c);

    const records = await listRecentChanges({
      collectionIds: [c.collectionId],
      windowDays: 7,
      changeType: "new",
      limit: 20,
    });

    expect(records.map((r) => r.title)).toEqual(["Very fresh", "Fresh new"]);
  });

  it("change_type=updated returns only pre-window docs re-indexed within the window", async () => {
    const c = await seedCollection("feed-updated");
    await seedStandardWindow(c);

    const records = await listRecentChanges({
      collectionIds: [c.collectionId],
      windowDays: 7,
      changeType: "updated",
      limit: 20,
    });

    expect(records.map((r) => r.title)).toEqual(["Old updated"]);
  });

  it("a wider window pulls in older changes; limit trims the tail", async () => {
    const c = await seedCollection("feed-window");
    await seedStandardWindow(c);

    const wide = await listRecentChanges({
      collectionIds: [c.collectionId],
      windowDays: 60,
      changeType: "any",
      limit: 20,
    });
    expect(wide.map((r) => r.title)).toEqual(["Very fresh", "Fresh new", "Old updated", "Stale"]);

    const limited = await listRecentChanges({
      collectionIds: [c.collectionId],
      windowDays: 60,
      changeType: "any",
      limit: 2,
    });
    expect(limited.map((r) => r.title)).toEqual(["Very fresh", "Fresh new"]);
  });

  it("the type ceiling maps PageType → source_document.kind (file spans uploads)", async () => {
    const c = await seedCollection("feed-types");
    const now = Date.now();
    await seedDoc(c, {
      externalId: "page",
      title: "Web page",
      kind: "web_page",
      createdAt: new Date(now - 1 * DAY),
      indexedAt: new Date(now - 1 * DAY),
    });
    await seedDoc(c, {
      externalId: "upload",
      title: "Uploaded file",
      kind: "manual_upload",
      createdAt: new Date(now - 1 * DAY),
      indexedAt: new Date(now - 1 * DAY),
    });

    const onlyFiles = await listRecentChanges({
      collectionIds: [c.collectionId],
      types: ["file"],
      windowDays: 7,
      changeType: "any",
      limit: 20,
    });
    expect(onlyFiles.map((r) => r.title)).toEqual(["Uploaded file"]);
    expect(onlyFiles[0]?.type).toBe("file");

    const onlyPages = await listRecentChanges({
      collectionIds: [c.collectionId],
      types: ["web_page"],
      windowDays: 7,
      changeType: "any",
      limit: 20,
    });
    expect(onlyPages.map((r) => r.title)).toEqual(["Web page"]);
  });

  it("surfaces the content date and url per record", async () => {
    const c = await seedCollection("feed-fields");
    const now = Date.now();
    await seedDoc(c, {
      externalId: "dated",
      title: "Dated page",
      createdAt: new Date(now - 1 * DAY),
      indexedAt: new Date(now - 1 * DAY),
      effectiveDate: new Date("2026-02-15T00:00:00Z"),
    });

    const [record] = await listRecentChanges({
      collectionIds: [c.collectionId],
      windowDays: 7,
      changeType: "any",
      limit: 20,
    });
    expect(record?.url).toBe("https://example.test/dated");
    expect(record?.content_date?.slice(0, 10)).toBe("2026-02-15");
    expect(record?.collection).toBe("feed-fields");
  });

  it("tools/list pins the golden schema and tools/call returns structured JSON", async () => {
    const c = await seedCollection("feed-wire");
    await seedStandardWindow(c);

    const server = await createMcpServerFromTemplate({
      slug: "feed-server",
      name: "Feed server",
      templateId: "knowledge",
      parameterValues: { collections: ["feed-wire"], enable_recent_changes: true },
    });

    const instance = await createMcpServerInstance({
      mcpServerId: server.id,
      ctx: {
        mcpServerId: server.id,
        mcpServerSlug: "feed-server",
        publicBaseUrl: "http://localhost:3001",
        caller: null,
      },
    });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await instance.connect(serverTransport);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    await client.connect(clientTransport);

    const { tools } = await client.listTools();
    const tool = tools.find((t) => t.name === "list_recent_changes");
    expect(tool).toBeTruthy();
    await expect(JSON.stringify(tool, null, 2)).toMatchFileSnapshot(
      "./golden/list_recent_changes.json",
    );

    const result = (await client.callTool({
      name: "list_recent_changes",
      arguments: { window_days: 7, change_type: "any" },
    })) as {
      content: { type: string; text?: string }[];
      structuredContent?: {
        window_days: number;
        change_type: string;
        count: number;
        results: RecentChangeRecord[];
      };
    };
    const parsed = result.structuredContent;
    if (!parsed) throw new Error("expected structuredContent");
    expect(parsed.window_days).toBe(7);
    expect(parsed.change_type).toBe("any");
    expect(parsed.count).toBe(3);
    expect(parsed.results.map((r) => r.title)).toEqual(["Very fresh", "Fresh new", "Old updated"]);
    // The text channel is a readable feed of the same capped set.
    const text = result.content.find((b) => b.type === "text")?.text ?? "";
    expect(text).toContain("3 changes in the last 7 days");
    expect(text).toContain("Very fresh");

    await client.close();
  });
});

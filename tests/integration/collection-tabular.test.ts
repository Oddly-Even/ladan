/**
 * Collection-scoped tabular tools (datasets) end-to-end:
 *
 *   1. `performUpload` accepts a CSV into a collection; the tabular ingest
 *      fills `tabular_metadata` and writes ZERO chunk rows.
 *   2. A `knowledge` server with `enable_tabular` exposes list_datasets /
 *      inspect_dataset / query_dataset / assert_dataset.
 *   3. list → inspect → query round-trip over a collection CSV (DuckDB).
 *   4. assert_dataset reports pass/fail per check.
 *   5. Capability gating: a ceiling without `tabular` drops the four tools;
 *      granting `tabular` keeps them. A collection ceiling disjoint from the
 *      server clamps them away entirely.
 *   6. Cross-collection isolation: a file in collection B is opaquely
 *      forbidden to a server scoped to collection A.
 *   7. A non-tabular collection file gets the "not tabular" pointer.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chunk, uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection, listCollectionTabularStates } from "@/lib/providers/collections";
import {
  createDatasetSourceForCollection,
  ensureManualUploadDataSourceForCollection,
  listAllDataSources,
} from "@/lib/data-sources/data-sources";
import { createMcpServerFromTemplate, type McpServerPublic } from "@/lib/mcp/mcp-servers";
import { createMcpServerInstance } from "@/lib/mcp/server";
import type { ApiKeyCeiling } from "@/lib/auth/api-keys";
import { performUpload } from "@/lib/files/upload";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { closeQueueConnections } from "@/lib/queue/queues";
import { buildFileRef } from "@/lib/mcp/tools/session-files/file-ref";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
// Side-effect: register the bundled templates.
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, embedding_cache, completion_model, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, uploaded_file, staged_file RESTART IDENTITY CASCADE`,
  );
});

const CSV_FIXTURE = [
  "municipality,kpi,year,value",
  "Ale,N00945,2024,42.1",
  "Ale,N00945,2023,40.8",
  "Alingsås,N00945,2024,38.5",
  "Alingsås,N00945,2023,37.9",
  "Borås,N00945,2024,45.0",
].join("\n");

async function makeModel(slug: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  return createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: DIM,
  });
}

/** Upload a CSV into a collection and run its (tabular) ingest synchronously. */
async function uploadCollectionCsv(collectionSlug: string, filename = "kpi.csv") {
  const file = new File([CSV_FIXTURE], filename, { type: "text/csv" });
  const result = await performUpload(collectionSlug, file);
  await processFileIngest(result.id);
  return result;
}

async function tabularKnowledgeServer(slug: string, collectionSlugs: string[]) {
  return createMcpServerFromTemplate({
    slug,
    name: `Tabular knowledge ${slug}`,
    templateId: "knowledge",
    parameterValues: { collections: collectionSlugs, enable_tabular: true },
    auth: { mode: "none" },
  });
}

async function connectedClient(server: McpServerPublic, keyCeiling: ApiKeyCeiling | null = null) {
  const instance = await createMcpServerInstance({
    mcpServerId: server.id,
    ctx: {
      mcpServerId: server.id,
      mcpServerSlug: server.slug,
      publicBaseUrl: "http://localhost:3001",
      caller: null,
    },
    ...(keyCeiling
      ? {
          access: {
            apiKeyId: "11111111-1111-1111-1111-111111111111",
            identity: null,
            keyCeiling,
          },
        }
      : {}),
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await instance.connect(serverTransport);
  const client = new Client({ name: "collection-tabular-test", version: "1.0.0" });
  await client.connect(clientTransport);
  return client;
}

type CallToolText = { content: Array<{ type: string; text?: string }>; isError?: boolean };

function textPayload(result: unknown): string {
  const r = result as CallToolText;
  const first = r.content[0]!;
  if (first.type !== "text" || typeof first.text !== "string") {
    throw new Error(`expected text content, got ${first.type}`);
  }
  return first.text;
}

describe("collection tabular ingest", () => {
  it("accepts a CSV upload into a collection; tabular ingest caches schema, writes no chunks", async () => {
    const model = await makeModel("col-tab-ingest");
    await createCollection({ slug: "tab-a", name: "Tab A", embeddingModelId: model.id });

    const upload = await uploadCollectionCsv("tab-a");
    expect(upload.kind).toBe("accepted");

    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, upload.id));
    expect(row?.status).toBe("ready");
    expect(row?.collectionId).not.toBeNull();
    expect(row?.tabularMetadata?.kind).toBe("csv");
    expect(row?.tabularMetadata?.sheets[0]?.rowCount).toBe(5);
    expect(row?.tabularMetadata?.sheets[0]?.columns.map((c) => c.name)).toEqual([
      "municipality",
      "kpi",
      "year",
      "value",
    ]);

    const chunks = await db.select().from(chunk).where(eq(chunk.uploadedFileId, upload.id));
    expect(chunks.length).toBe(0);
  });
});

describe("listCollectionTabularStates", () => {
  it("a dataset source with no ingested files reads `pending` — intent counts before the first pull lands", async () => {
    const model = await makeModel("col-tab-state-pend");
    const col = await createCollection({
      slug: "tab-state-a",
      name: "Tab State A",
      embeddingModelId: model.id,
    });
    await createDatasetSourceForCollection("tab-state-a", {
      name: "Kolada KPIs",
      config: { provider: "kolada" },
    });

    const states = await listCollectionTabularStates();
    expect(states.get(col.id)).toBe("pending");
  });

  it("a ready tabular file reads `ready`, and wins over a coexisting dataset source", async () => {
    const model = await makeModel("col-tab-state-ready");
    const col = await createCollection({
      slug: "tab-state-b",
      name: "Tab State B",
      embeddingModelId: model.id,
    });
    await createDatasetSourceForCollection("tab-state-b", {
      name: "Kolada KPIs",
      config: { provider: "kolada" },
    });
    await uploadCollectionCsv("tab-state-b");

    const states = await listCollectionTabularStates();
    expect(states.get(col.id)).toBe("ready");
  });

  it("an uploaded csv without any dataset source still reads `ready`", async () => {
    const model = await makeModel("col-tab-state-csv");
    const col = await createCollection({
      slug: "tab-state-c",
      name: "Tab State C",
      embeddingModelId: model.id,
    });
    await uploadCollectionCsv("tab-state-c");

    const states = await listCollectionTabularStates();
    expect(states.get(col.id)).toBe("ready");
  });

  it("a collection with neither tabular files nor dataset sources is absent", async () => {
    const model = await makeModel("col-tab-state-none");
    const col = await createCollection({
      slug: "tab-state-d",
      name: "Tab State D",
      embeddingModelId: model.id,
    });

    const states = await listCollectionTabularStates();
    expect(states.has(col.id)).toBe(false);
  });
});

describe("listAllDataSources — dataset tabular tallies", () => {
  it("reports table files + rows for dataset sources (documents stay 0)", async () => {
    const model = await makeModel("col-tab-overview");
    await createCollection({
      slug: "tab-state-e",
      name: "Tab State E",
      embeddingModelId: model.id,
    });
    const ds = await createDatasetSourceForCollection("tab-state-e", {
      name: "Kolada KPIs",
      config: { provider: "kolada" },
    });

    // Before the first pull lands: source exists, zero files — not null.
    let item = (await listAllDataSources()).find((i) => i.id === ds.id);
    expect(item?.documentCount).toBe(0);
    expect(item?.tabularFileCount).toBe(0);
    expect(item?.tabularRowCount).toBe(0);

    // Land a CSV attributed to the dataset source (what processDatasetPull does).
    const file = new File([CSV_FIXTURE], "kolada.csv", { type: "text/csv" });
    const upload = await performUpload("tab-state-e", file, { dataSourceId: ds.id });
    await processFileIngest(upload.id);

    item = (await listAllDataSources()).find((i) => i.id === ds.id);
    expect(item?.documentCount).toBe(0);
    expect(item?.tabularFileCount).toBe(1);
    expect(item?.tabularRowCount).toBe(5);
  });

  it("non-dataset sources carry null tallies — they keep the document metric", async () => {
    const model = await makeModel("col-tab-overview-null");
    const col = await createCollection({
      slug: "tab-state-f",
      name: "Tab State F",
      embeddingModelId: model.id,
    });
    await ensureManualUploadDataSourceForCollection({ collectionId: col.id });

    const item = (await listAllDataSources()).find((i) => i.collectionSlug === "tab-state-f");
    expect(item?.kind).toBe("manual_upload");
    expect(item?.tabularFileCount).toBeNull();
    expect(item?.tabularRowCount).toBeNull();
  });
});

describe("knowledge template — enable_tabular", () => {
  it("exposes the four dataset tools alongside search_knowledge", async () => {
    const model = await makeModel("col-tab-tools");
    await createCollection({ slug: "tab-b", name: "Tab B", embeddingModelId: model.id });
    const server = await tabularKnowledgeServer("tab-tools", ["tab-b"]);

    const client = await connectedClient(server);
    const tools = await client.listTools();
    const names = tools.tools.map((t) => t.name).sort();
    expect(names).toEqual([
      "ask_user",
      "assert_dataset",
      "inspect_dataset",
      "list_datasets",
      "query_dataset",
      "search_knowledge",
      "what_i_can_help_with",
    ]);
    await client.close();
  });

  it("list → inspect → query round-trip over a collection CSV", async () => {
    const model = await makeModel("col-tab-rt");
    await createCollection({ slug: "tab-c", name: "Tab C", embeddingModelId: model.id });
    const upload = await uploadCollectionCsv("tab-c");
    const server = await tabularKnowledgeServer("tab-rt", ["tab-c"]);
    const client = await connectedClient(server);

    const listResult = (await client.callTool({ name: "list_datasets", arguments: {} })) as {
      content: { type: string; text?: string }[];
      structuredContent?: {
        total_count: number;
        datasets: Array<{ name: string; file_id: string }>;
      };
    };
    const listed = listResult.structuredContent;
    if (!listed) throw new Error("expected structuredContent");
    expect(listed.total_count).toBe(1);
    expect(listed.datasets[0]!.name).toBe("kpi.csv");
    const fileId: string = listed.datasets[0]!.file_id;
    expect(fileId).toBe(buildFileRef(upload.id, upload.name));
    // The text channel is a readable listing, not a JSON dump.
    const listText = listResult.content.find((b) => b.type === "text")?.text ?? "";
    expect(listText).toContain("kpi.csv");
    expect(listText).toContain(`file_id: ${fileId}`);

    const inspected = JSON.parse(
      textPayload(
        await client.callTool({ name: "inspect_dataset", arguments: { file_id: fileId } }),
      ),
    );
    expect(inspected.sheet.columns.map((c: { name: string }) => c.name)).toContain("municipality");
    expect(inspected.query_alias).toBe("t");

    const queried = JSON.parse(
      textPayload(
        await client.callTool({
          name: "query_dataset",
          arguments: {
            file_id: fileId,
            sql: "SELECT municipality, COUNT(*) AS n FROM t GROUP BY 1 ORDER BY 1",
          },
        }),
      ),
    );
    expect(queried.returned_rows).toBe(3);
    expect(queried.rows[0][0]).toBe("Ale");
    await client.close();
  });

  it("accepts a bare filename (not just the composite file_id) — resolves it to the dataset", async () => {
    const model = await makeModel("col-tab-bare");
    await createCollection({ slug: "tab-bare", name: "Tab Bare", embeddingModelId: model.id });
    await uploadCollectionCsv("tab-bare");
    const server = await tabularKnowledgeServer("tab-bare", ["tab-bare"]);
    const client = await connectedClient(server);

    // Pass the human filename a model would echo from what_i_can_help_with, NOT
    // the composite {slug}#{uuid}. It must still resolve and query.
    const inspected = JSON.parse(
      textPayload(
        await client.callTool({ name: "inspect_dataset", arguments: { file_id: "kpi.csv" } }),
      ),
    );
    expect(inspected.sheet.columns.map((c: { name: string }) => c.name)).toContain("municipality");

    const queried = JSON.parse(
      textPayload(
        await client.callTool({
          name: "query_dataset",
          arguments: { file_id: "kpi.csv", sql: "SELECT COUNT(*) AS n FROM t" },
        }),
      ),
    );
    expect(Number(queried.rows[0][0])).toBe(5);

    // An unknown bare name points the model at list_datasets rather than dead-ending.
    const miss = textPayload(
      await client.callTool({ name: "inspect_dataset", arguments: { file_id: "nope.csv" } }),
    );
    expect(miss).toContain("list_datasets");
    await client.close();
  });

  it("assert_dataset reports pass/fail per check", async () => {
    const model = await makeModel("col-tab-assert");
    await createCollection({ slug: "tab-d", name: "Tab D", embeddingModelId: model.id });
    const upload = await uploadCollectionCsv("tab-d");
    const server = await tabularKnowledgeServer("tab-assert", ["tab-d"]);
    const client = await connectedClient(server);

    const fileId = buildFileRef(upload.id, upload.name);
    const result = JSON.parse(
      textPayload(
        await client.callTool({
          name: "assert_dataset",
          arguments: {
            file_id: fileId,
            checks: [
              { name: "five rows", sql: "SELECT COUNT(*) = 5 FROM t" },
              { name: "wrong total", sql: "SELECT COUNT(*) = 99 FROM t" },
            ],
          },
        }),
      ),
    );
    expect(result.passed).toBe(1);
    expect(result.failed).toBe(1);
    expect(result.all_passed).toBe(false);
    await client.close();
  });

  it("capability gating: no `tabular` in the ceiling drops the dataset tools; granting it keeps them", async () => {
    const model = await makeModel("col-tab-cap");
    const col = await createCollection({
      slug: "tab-e",
      name: "Tab E",
      embeddingModelId: model.id,
    });
    const server = await tabularKnowledgeServer("tab-cap", ["tab-e"]);

    const without = await connectedClient(server, {
      collectionIds: [col.id],
      capabilities: ["knowledge"],
    });
    const namesWithout = (await without.listTools()).tools.map((t) => t.name);
    expect(namesWithout).toContain("search_knowledge");
    expect(namesWithout).not.toContain("query_dataset");
    expect(namesWithout).not.toContain("list_datasets");
    await without.close();

    const withTabular = await connectedClient(server, {
      collectionIds: [col.id],
      capabilities: ["knowledge", "tabular"],
    });
    const namesWith = (await withTabular.listTools()).tools.map((t) => t.name);
    expect(namesWith).toContain("query_dataset");
    expect(namesWith).toContain("list_datasets");
    expect(namesWith).toContain("inspect_dataset");
    expect(namesWith).toContain("assert_dataset");
    await withTabular.close();
  });

  it("a collection ceiling disjoint from the server clamps the dataset tools away", async () => {
    const model = await makeModel("col-tab-clamp");
    await createCollection({ slug: "tab-f", name: "Tab F", embeddingModelId: model.id });
    const other = await createCollection({
      slug: "tab-g",
      name: "Tab G",
      embeddingModelId: model.id,
    });
    // ask_user (always-on, collection-free) keeps the tool surface non-empty —
    // a server whose every tool clamps away stops advertising tools/list.
    const server = await createMcpServerFromTemplate({
      slug: "tab-clamp",
      name: "Tabular knowledge tab-clamp",
      templateId: "knowledge",
      parameterValues: { collections: ["tab-f"], enable_tabular: true, enable_ask_user: true },
      auth: { mode: "none" },
    });

    const client = await connectedClient(server, {
      collectionIds: [other.id],
      capabilities: null,
    });
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("ask_user");
    expect(names).not.toContain("search_knowledge");
    expect(names).not.toContain("query_dataset");
    expect(names).not.toContain("list_datasets");
    await client.close();
  });

  it("cross-collection isolation: a file in another collection is opaquely forbidden", async () => {
    const model = await makeModel("col-tab-iso");
    await createCollection({ slug: "tab-h", name: "Tab H", embeddingModelId: model.id });
    await createCollection({ slug: "tab-i", name: "Tab I", embeddingModelId: model.id });
    const foreign = await uploadCollectionCsv("tab-i", "secret.csv");
    const server = await tabularKnowledgeServer("tab-iso", ["tab-h"]);
    const client = await connectedClient(server);

    const result = (await client.callTool({
      name: "query_dataset",
      arguments: {
        file_id: buildFileRef(foreign.id, foreign.name),
        sql: "SELECT COUNT(*) FROM t",
      },
    })) as CallToolText;
    expect(result.isError).toBe(true);
    expect(textPayload(result)).toContain("forbidden or unknown file");
    await client.close();
  });

  it("a non-tabular collection file gets the 'not tabular' pointer", async () => {
    const model = await makeModel("col-tab-prose");
    await createCollection({ slug: "tab-j", name: "Tab J", embeddingModelId: model.id });
    const prose = new File(["Plain prose document.\n"], "notes.txt", { type: "text/plain" });
    const upload = await performUpload("tab-j", prose);
    await processFileIngest(upload.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });
    const server = await tabularKnowledgeServer("tab-prose", ["tab-j"]);
    const client = await connectedClient(server);

    const result = (await client.callTool({
      name: "inspect_dataset",
      arguments: { file_id: buildFileRef(upload.id, upload.name) },
    })) as CallToolText;
    expect(result.isError).toBe(true);
    expect(textPayload(result)).toContain("not tabular");
    await client.close();
  });
});

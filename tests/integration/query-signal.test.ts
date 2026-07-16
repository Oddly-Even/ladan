/**
 * query_signal capture (Phase A of the gap-analytics track).
 *
 *  1. `recordQuerySignal` inserts a row, runs the query through the audit
 *     redactor (personnummer / email stripped), and persists the retrieval
 *     outcome columns (hitCount / topScore / groundedness / result).
 *  2. The live `search_knowledge` tool handler writes exactly one signal row
 *     per call. Driven in-process against a collection with no reconciled
 *     Tier-2 table, so the search returns zero hits without an embedding
 *     backend — enough to prove the handler records the signal and the
 *     redaction runs on the real path.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { instanceSettings, querySignal } from "@/lib/db/schema";
import {
  classifyWeakSignal,
  listQuerySignals,
  recordQuerySignal,
} from "@/lib/analytics/query-signal";
import { invalidateQueryTrackingCache } from "@/lib/analytics/query-tracking";
import { buildSearchKnowledgeTool } from "@/lib/mcp/tools/search-knowledge";
import { invalidateScopeCountCache } from "@/lib/mcp/search-service";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { performUpload } from "@/lib/files/upload";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { closeQueueConnections } from "@/lib/queue/queues";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolContext } from "@/lib/mcp/templates/types";

const DIM = 1536;
// query_signal.mcp_server_id has no FK, so a synthetic but well-formed uuid
// stands in for a provisioned server without one having to exist.
const SERVER_ID = "11111111-1111-1111-1111-111111111111";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE query_signal, mcp_server, collection, embedding_model, embedding_cache, provider_credential, data_source, source_document, chunk, uploaded_file, staged_file RESTART IDENTITY CASCADE`,
  );
  // The tabular-only-scope check is TTL-cached per collection set — drop it so
  // each test sees its own fixtures.
  invalidateScopeCountCache();
  // Recording is opt-in (default off) — these tests exercise the recorder, so
  // flip the instance toggle on and drop the fail-closed cache.
  await db
    .insert(instanceSettings)
    .values({ id: "singleton", queryTrackingEnabled: true })
    .onConflictDoUpdate({ target: instanceSettings.id, set: { queryTrackingEnabled: true } });
  invalidateQueryTrackingCache();
});

describe("recordQuerySignal", () => {
  it("persists the outcome columns and redacts the query text", async () => {
    await recordQuerySignal({
      toolKind: "search_knowledge",
      toolName: "search_knowledge",
      // Personnummer + email must not survive into the stored row.
      query: "bygglov 19850101-1234 ansok via anna.andersson@example.com",
      mcpServerId: SERVER_ID,
      mcpSessionId: "sess-1",
      collectionId: null,
      hitCount: 3,
      topScore: 0.87,
      result: "ok",
    });

    const rows = await db.select().from(querySignal);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.toolKind).toBe("search_knowledge");
    expect(row.hitCount).toBe(3);
    expect(row.topScore).toBeCloseTo(0.87, 5);
    expect(row.groundedness).toBeNull();
    expect(row.result).toBe("ok");
    expect(row.mcpSessionId).toBe("sess-1");
    // Redaction ran: no raw personnummer / email remains, the topic word does.
    expect(row.queryText).toContain("bygglov");
    expect(row.queryText).not.toContain("19850101-1234");
    expect(row.queryText).not.toContain("anna.andersson@example.com");
    expect(row.queryText).toContain("[REDACTED]");
  });

  it("records an error outcome and a null topScore for a failed call", async () => {
    await recordQuerySignal({
      toolKind: "overview",
      toolName: "overview",
      query: "lägesbild trafik",
      hitCount: 0,
      result: "error",
    });
    const [row] = await db.select().from(querySignal);
    expect(row?.result).toBe("error");
    expect(row?.hitCount).toBe(0);
    expect(row?.topScore).toBeNull();
    expect(row?.retrieved).toBeNull();
  });

  it("stores the retrieved-source record and lists it back", async () => {
    await recordQuerySignal({
      toolKind: "search_knowledge",
      toolName: "search_knowledge",
      query: "parkeringstillstånd",
      hitCount: 2,
      topScore: 0.9,
      retrieved: [
        {
          sourceDocumentId: "22222222-2222-2222-2222-222222222222",
          chunkId: "33333333-3333-3333-3333-333333333333",
          score: 0.9,
          sourceUrl: "https://example.com/parkering",
          title: "Parkeringstillstånd",
        },
        {
          sourceDocumentId: null,
          chunkId: null,
          score: 0.5,
          sourceUrl: "https://example.com/avgifter",
          title: null,
        },
      ],
      result: "ok",
    });

    const { items, total } = await listQuerySignals();
    expect(total).toBe(1);
    expect(items[0]?.retrieved).toHaveLength(2);
    expect(items[0]?.retrieved?.[0]).toMatchObject({
      sourceUrl: "https://example.com/parkering",
      title: "Parkeringstillstånd",
    });
  });
});

describe("search_knowledge handler — signal capture", () => {
  async function collectionFixture() {
    const cred = await createProviderCredential({
      kind: "openai",
      label: "qs-cred",
      apiKey: "sk-test-qs-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "qs-model",
      providerCredentialId: cred.id,
      modelName: "fake-embed-1536",
      dim: DIM,
    });
    return createCollection({ slug: "qs-col", name: "QS", embeddingModelId: model.id });
  }

  /** Build the tool and pull out its registered handler via a stub server. */
  function captureHandler(collectionId: string) {
    let handler: ((input: unknown, extra: unknown) => Promise<unknown>) | undefined;
    const stub = {
      registerTool: (_name: string, _cfg: unknown, h: typeof handler) => {
        handler = h;
      },
    } as unknown as McpServer;
    buildSearchKnowledgeTool({
      toolName: "search_knowledge",
      config: { collectionIds: [collectionId] },
      ctx: { mcpServerId: SERVER_ID } as ToolContext,
      // Deterministic embedder: a zero vector of the model's dim. With no
      // reconciled Tier-2 table the search returns [] regardless of the vector.
      searchDeps: { embedQuery: async () => new Array(DIM).fill(0) },
    }).register(stub);
    if (!handler) throw new Error("tool did not register a handler");
    return handler;
  }

  it("writes one signal row per call with hitCount 0 and the redacted query", async () => {
    const collection = await collectionFixture();
    const handler = captureHandler(collection.id);

    const result = (await handler(
      { query: "öppettider stadshuset 19850101-1234", mode: "broad" },
      { sessionId: "sess-x" },
    )) as { content: Array<{ type: string; text?: string }> };
    // No reconciled table → the zero-hits sentinel.
    expect(result.content).toEqual([{ type: "text", text: "No matches." }]);

    const rows = await db.select().from(querySignal);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.toolKind).toBe("search_knowledge");
    expect(row.toolName).toBe("search_knowledge");
    expect(row.hitCount).toBe(0);
    expect(row.topScore).toBeNull();
    expect(row.result).toBe("ok");
    expect(row.mcpServerId).toBe(SERVER_ID);
    expect(row.mcpSessionId).toBe("sess-x");
    expect(row.collectionId).toBe(collection.id);
    expect(row.queryText).toContain("öppettider");
    expect(row.queryText).not.toContain("19850101-1234");
  });

  it("redirects to the dataset tools over a tabular-only scope and records `redirected`", async () => {
    const collection = await collectionFixture();
    // Land a ready tabular file so the scope holds datasets but no text.
    const csv = new File(
      ["municipality,kpi,year,value\nAle,N00945,2024,42.1\n"],
      "kolada-utbildning-och-arbetsliv-g2kpi113810.csv",
      { type: "text/csv" },
    );
    const upload = await performUpload("qs-col", csv);
    await processFileIngest(upload.id);
    invalidateScopeCountCache();

    const handler = captureHandler(collection.id);
    const result = (await handler(
      { query: "KPI_title N00905 N00906", mode: "broad" },
      { sessionId: "sess-t" },
    )) as { content: Array<{ type: string; text?: string }> };

    // The model gets a pointer to the dataset tools, not "No matches.".
    expect(result.content[0]?.text).toContain("list_datasets");
    expect(result.content[0]?.text).toContain("query_dataset");

    const rows = await db.select().from(querySignal);
    expect(rows).toHaveLength(1);
    const row = rows[0]!;
    expect(row.result).toBe("redirected");
    expect(row.hitCount).toBe(0);
    // A redirect is a routing correction — never a weak signal / content gap.
    expect(
      classifyWeakSignal({
        result: row.result,
        hitCount: row.hitCount,
        topScore: row.topScore,
        groundedness: row.groundedness,
      }),
    ).toEqual([]);
  });

  it("classifyWeakSignal still flags a genuine zero-hit as a gap", () => {
    expect(
      classifyWeakSignal({ result: "ok", hitCount: 0, topScore: null, groundedness: null }),
    ).toEqual(["zero_hit"]);
  });
});

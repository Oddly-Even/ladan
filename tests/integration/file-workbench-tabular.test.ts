/**
 * file-workbench tabular (CSV) Phase 1 end-to-end:
 *
 *   1. Upload a small CSV via `performMcpUpload`.
 *   2. Process the tabular ingest synchronously (`processFileIngest` branches
 *      on `getTabularKind` → `processTabularIngest`); confirm the row flips
 *      to `ready` with `tabular_metadata` populated and zero `chunk` rows.
 *   3. `inspect_table` returns the cached columns + sample rows.
 *   4. `query_table` executes COUNT(*) and a GROUP BY aggregate via DuckDB.
 *   5. `qa` and `summarize` reject tabular file_ids with a pointer to the
 *      right tool.
 *   6. `inspect_table` rejects non-tabular file_ids with a pointer to qa.
 *   7. Cross-session isolation: a tabular file uploaded by session A is
 *      invisible to session B's `inspect_table`.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chunk, uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { performMcpUpload } from "@/lib/files/mcp-upload";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { closeQueueConnections } from "@/lib/queue/queues";
import { POST as mcpRoutePost } from "@/app/mcp/[slug]/route";
// Side-effect: register the bundled file-workbench template.
import "@/mcp-templates";

import { buildFileRef, parseFileRef } from "@/lib/mcp/tools/file-workbench/file-ref";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { deterministicChatModel } from "../helpers/deterministic-chat";

const DIM = 1536;

function uuidOf(fileId: string): string {
  return parseFileRef(fileId).uuid;
}

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, completion_model, provider_credential, crawl_source, crawl_run, page, chunk, uploaded_file, staged_file RESTART IDENTITY CASCADE`,
  );
});

async function setupServer(slug: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: DIM,
  });
  const chatModelRow = await createCompletionModel({
    name: `${slug}-chat`,
    providerCredentialId: cred.id,
    modelName: "gpt-4o-mini",
  });
  const server = await createMcpServerFromTemplate({
    slug,
    name: `Workbench ${slug}`,
    templateId: "file-workbench",
    parameterValues: {
      embedding_model_id: model.id,
      completion_model_id: chatModelRow.id,
      file_ttl_hours: 24,
      max_files_per_session: 20,
    },
  });
  return { server, model, cred, chatModelRow };
}

async function connectedClient(
  mcpServerId: string,
  slug: string,
  sessionId: string | undefined,
  toolDeps?: Parameters<typeof createMcpServerInstance>[0]["toolDeps"],
) {
  const server = await createMcpServerInstance({
    mcpServerId,
    ctx: {
      mcpServerId,
      mcpServerSlug: slug,
      publicBaseUrl: "http://localhost:3001",
    },
    toolDeps,
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  if (sessionId) serverTransport.sessionId = sessionId;
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return { client };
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

/** Fixed fixture used across the tests in this file. */
const CSV_FIXTURE = [
  "name,department,salary",
  "Alice,Engineering,90000",
  "Bob,Engineering,85000",
  "Carol,Sales,70000",
  "Dave,Sales,72000",
  "Eve,Marketing,68000",
].join("\n");

async function uploadCsv(
  slug: string,
  sessionId: string,
  filename = "people.csv",
  body = CSV_FIXTURE,
) {
  const file = new File([body], filename, { type: "text/csv" });
  const upload = await performMcpUpload(slug, sessionId, file);
  // The tabular ingest path doesn't touch the embedder; no need to inject one.
  await processFileIngest(uuidOf(upload.file_id));
  return upload;
}

describe("file-workbench tabular (Phase 1: CSV)", () => {
  it("registers inspect_table + query_table alongside the existing tools", async () => {
    const { server } = await setupServer("workbench-tab-tools");
    const { client } = await connectedClient(server.id, server.slug, "session-tools");
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name).sort()).toEqual([
      "delete_file",
      "ingest_urls",
      "inspect_table",
      "list_files",
      "qa",
      "query_table",
      "summarize",
    ]);
  });

  it("tabular ingest: skips chunks, caches schema + sample in tabular_metadata", async () => {
    const { server } = await setupServer("workbench-tab-ingest");
    const sessionId = "session-ingest";
    const upload = await uploadCsv(server.slug, sessionId);

    const [row] = await db
      .select()
      .from(uploadedFile)
      .where(eq(uploadedFile.id, uuidOf(upload.file_id)));
    expect(row?.status).toBe("ready");
    expect(row?.tabularMetadata).not.toBeNull();
    expect(row?.tabularMetadata?.kind).toBe("csv");
    expect(row?.tabularMetadata?.sheets).toHaveLength(1);
    const sheet = row!.tabularMetadata!.sheets[0]!;
    expect(sheet.name).toBe("Sheet1");
    expect(sheet.columns.map((c) => c.name)).toEqual(["name", "department", "salary"]);
    expect(sheet.rowCount).toBe(5);
    expect(sheet.sampleRows).toHaveLength(5);
    expect(sheet.sheetStorageKey).toBe(row!.storageKey);

    // The chunk pipeline must NOT have produced rows for this file.
    const chunkRows = await db
      .select()
      .from(chunk)
      .where(eq(chunk.uploadedFileId, uuidOf(upload.file_id)));
    expect(chunkRows).toHaveLength(0);
  });

  it("inspect_table: returns the cached schema and sample rows", async () => {
    const { server } = await setupServer("workbench-tab-inspect");
    const sessionId = "session-inspect";
    const upload = await uploadCsv(server.slug, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "inspect_table",
      arguments: { file_id: upload.file_id },
    });
    const parsed = JSON.parse(textPayload(result)) as {
      name: string;
      kind: string;
      sheet: {
        name: string;
        columns: Array<{ name: string; type: string }>;
        row_count: number;
        sample_rows: Array<Record<string, unknown>>;
      };
      available_sheets: string[];
      query_alias: string;
    };
    expect(parsed.name).toBe("people.csv");
    expect(parsed.kind).toBe("csv");
    expect(parsed.sheet.name).toBe("Sheet1");
    expect(parsed.sheet.columns.map((c) => c.name)).toEqual(["name", "department", "salary"]);
    expect(parsed.sheet.row_count).toBe(5);
    expect(parsed.sheet.sample_rows).toHaveLength(5);
    expect(parsed.available_sheets).toEqual(["Sheet1"]);
    expect(parsed.query_alias).toBe("t");
  });

  it("query_table: COUNT(*) returns the row count", async () => {
    const { server } = await setupServer("workbench-tab-count");
    const sessionId = "session-count";
    const upload = await uploadCsv(server.slug, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "query_table",
      arguments: { file_id: upload.file_id, sql: "SELECT COUNT(*) AS n FROM t" },
    });
    const parsed = JSON.parse(textPayload(result)) as {
      columns: string[];
      rows: unknown[][];
      returned_rows: number;
      truncated: boolean;
    };
    expect(parsed.columns).toEqual(["n"]);
    expect(parsed.rows).toHaveLength(1);
    // BIGINT comes back as a JSON-safe representation; coerce for the assert.
    expect(Number(parsed.rows[0]![0])).toBe(5);
    expect(parsed.truncated).toBe(false);
  });

  it("query_table: SUM + GROUP BY returns the expected aggregate", async () => {
    const { server } = await setupServer("workbench-tab-agg");
    const sessionId = "session-agg";
    const upload = await uploadCsv(server.slug, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "query_table",
      arguments: {
        file_id: upload.file_id,
        sql: "SELECT department, SUM(salary) AS total FROM t GROUP BY 1 ORDER BY 2 DESC",
      },
    });
    const parsed = JSON.parse(textPayload(result)) as {
      columns: string[];
      rows: unknown[][];
    };
    expect(parsed.columns).toEqual(["department", "total"]);
    expect(parsed.rows).toHaveLength(3);
    expect(parsed.rows[0]![0]).toBe("Engineering");
    expect(Number(parsed.rows[0]![1])).toBe(175000);
    expect(parsed.rows[1]![0]).toBe("Sales");
    expect(Number(parsed.rows[1]![1])).toBe(142000);
    expect(parsed.rows[2]![0]).toBe("Marketing");
    expect(Number(parsed.rows[2]![1])).toBe(68000);
  });

  it("query_table: DuckDB errors surface verbatim so the LLM can self-correct", async () => {
    const { server } = await setupServer("workbench-tab-err");
    const sessionId = "session-err";
    const upload = await uploadCsv(server.slug, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "query_table",
      arguments: { file_id: upload.file_id, sql: "SELECT nonexistent_column FROM t" },
    });
    const errored = result as CallToolText;
    expect(errored.isError).toBe(true);
    const parsed = JSON.parse(textPayload(errored)) as { error: string; sql: string };
    expect(parsed.error).toMatch(/nonexistent_column/i);
    expect(parsed.sql).toBe("SELECT nonexistent_column FROM t");
  });

  it("qa: rejects a tabular file_id with a pointer to query_table", async () => {
    const { server } = await setupServer("workbench-tab-qa-reject");
    const sessionId = "session-qa-reject";
    const upload = await uploadCsv(server.slug, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId, {
      searchDeps: {
        embedQuery: async (_c, q) => {
          const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
          return out.embeddings[0]!;
        },
      },
      qaGraphDeps: { buildChatModel: () => deterministicChatModel() },
    });
    const result = await client.callTool({
      name: "qa",
      arguments: { question: "what is the salary of Alice?", file_ids: [upload.file_id] },
    });
    const errored = result as CallToolText;
    expect(errored.isError).toBe(true);
    expect(errored.content[0]?.text ?? "").toMatch(/query_table|inspect_table/);
  });

  it("summarize: rejects a tabular file_id with a pointer to query_table", async () => {
    const { server } = await setupServer("workbench-tab-sum-reject");
    const sessionId = "session-sum-reject";
    const upload = await uploadCsv(server.slug, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId, {
      summarizeGraphDeps: { buildChatModel: () => deterministicChatModel() },
    });
    const result = await client.callTool({
      name: "summarize",
      arguments: { file_id: upload.file_id, style: "executive" },
    });
    const errored = result as CallToolText;
    expect(errored.isError).toBe(true);
    expect(errored.content[0]?.text ?? "").toMatch(/query_table|inspect_table/);
  });

  it("inspect_table: rejects a non-tabular file_id with a pointer to qa", async () => {
    const { server } = await setupServer("workbench-tab-non-tab");
    const sessionId = "session-non-tab";
    // Upload a plain-text (non-tabular) file and drive it through the chunk
    // ingest path with a deterministic embedder.
    const textFile = new File(["plain content"], "notes.txt", { type: "text/plain" });
    const upload = await performMcpUpload(server.slug, sessionId, textFile);
    await processFileIngest(uuidOf(upload.file_id), {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "inspect_table",
      arguments: { file_id: upload.file_id },
    });
    const errored = result as CallToolText;
    expect(errored.isError).toBe(true);
    expect(errored.content[0]?.text ?? "").toMatch(/not tabular|qa or summarize/);
  });

  it("inspect_table: cross-session attempt returns forbidden", async () => {
    const { server } = await setupServer("workbench-tab-iso");
    const sessionA = "session-A";
    const sessionB = "session-B";
    const upload = await uploadCsv(server.slug, sessionA);

    const { client } = await connectedClient(server.id, server.slug, sessionB);
    const result = await client.callTool({
      name: "inspect_table",
      arguments: { file_id: upload.file_id },
    });
    const errored = result as CallToolText;
    expect(errored.isError).toBe(true);
    expect(errored.content[0]?.text ?? "").toMatch(/forbidden|expired|not-yet-ready/);
  });

  it("query_table: refuses when the session header is missing", async () => {
    const { server } = await setupServer("workbench-tab-no-session");
    const sessionId = "session-real";
    const upload = await uploadCsv(server.slug, sessionId);

    const { client } = await connectedClient(server.id, server.slug, undefined);
    const result = await client.callTool({
      name: "query_table",
      arguments: { file_id: upload.file_id, sql: "SELECT 1" },
    });
    const errored = result as CallToolText;
    expect(errored.isError).toBe(true);
    expect(errored.content[0]?.text ?? "").toMatch(/Mcp-Session-Id/);
  });

  it("query_table: two sequential calls in the same session against the same file both succeed", async () => {
    // Reproduces the in-prod scenario where a user asks a follow-up question
    // and the second query_table call fails with "forbidden/expired". The
    // session_id stays the same; the row is still ready + tabular_metadata
    // populated; expiresAt is still in the future. Both calls must succeed.
    const { server } = await setupServer("workbench-tab-twice");
    const sessionId = "session-twice";
    const upload = await uploadCsv(server.slug, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);

    const first = await client.callTool({
      name: "query_table",
      arguments: { file_id: upload.file_id, sql: "SELECT COUNT(*) AS n FROM t" },
    });
    expect((first as CallToolText).isError).toBeFalsy();

    const second = await client.callTool({
      name: "query_table",
      arguments: {
        file_id: upload.file_id,
        sql: "SELECT department FROM t WHERE name = 'Alice'",
      },
    });
    const erroredSecond = second as CallToolText;
    expect(erroredSecond.isError).toBeFalsy();
    const parsed = JSON.parse(textPayload(erroredSecond)) as {
      columns: string[];
      rows: unknown[][];
    };
    expect(parsed.columns).toEqual(["department"]);
    expect(parsed.rows[0]![0]).toBe("Engineering");
  });

  it("route: reconstitutes a session id the server has never seen (simulates restart)", async () => {
    // The real-world scenario: eneo persists the Mcp-Session-Id on its
    // chat-session row. After a knowledge-server restart, the in-memory
    // SESSIONS map is empty, but eneo replays the old id on the next tool
    // call. The reconstitute path must handle the request in stateless mode
    // bound to that id, not 400.
    //
    // We drive the actual route handler (`POST /mcp/[slug]/route.ts`) with
    // a constructed Request — without going through `initialize` first.
    const { server } = await setupServer("workbench-tab-restart");
    const sessionId = "persisted-session-id-from-eneo-chat";

    // 1. Upload + ingest under that exact session id, using the same
    //    service helpers eneo uses (this binds the file to the session).
    const upload = await uploadCsv(server.slug, sessionId);

    // 2. Build a tools/call request directly against the route — no
    //    initialize, no SESSIONS entry. This is what eneo's first
    //    post-restart tool call looks like to the route.
    const jsonRpc = {
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "query_table",
        arguments: { file_id: upload.file_id, sql: "SELECT COUNT(*) AS n FROM t" },
      },
    };
    const req = new Request(`http://localhost:3001/mcp/${server.slug}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${server.mcpBearerToken}`,
        "mcp-session-id": sessionId,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(jsonRpc),
    });

    const res = await mcpRoutePost(req, { params: Promise.resolve({ slug: server.slug }) });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      jsonrpc: string;
      result?: { content: Array<{ type: string; text: string }>; isError?: boolean };
      error?: unknown;
    };
    expect(body.error).toBeUndefined();
    expect(body.result?.isError).toBeFalsy();
    const text = body.result?.content[0]?.text ?? "";
    const parsed = JSON.parse(text) as { columns: string[]; rows: unknown[][] };
    expect(parsed.columns).toEqual(["n"]);
    expect(Number(parsed.rows[0]![0])).toBe(5);
  });

  it("route: rejects an Mcp-Session-Id with invalid characters", async () => {
    const { server } = await setupServer("workbench-tab-badsid");
    const req = new Request(`http://localhost:3001/mcp/${server.slug}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${server.mcpBearerToken}`,
        "mcp-session-id": "../../../etc/passwd",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const res = await mcpRoutePost(req, { params: Promise.resolve({ slug: server.slug }) });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/invalid Mcp-Session-Id/i);
  });

  it("file_id helper: composite shape for csv preserves the .csv extension", async () => {
    const { server } = await setupServer("workbench-tab-slug");
    const sessionId = "session-slug";
    const upload = await uploadCsv(server.slug, sessionId, "Q4 Sales Report.csv");
    expect(upload.file_id).toMatch(/^q4-sales-report\.csv#[0-9a-f-]{36}$/);
    expect(buildFileRef(uuidOf(upload.file_id), "Q4 Sales Report.csv")).toBe(upload.file_id);
  });
});

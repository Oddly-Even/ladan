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
import ExcelJS from "exceljs";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { chunk, uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { resolveDeploymentRuntimeModels } from "@/lib/runtime/policy";
import { runtimeToolResolver } from "@/lib/runtime/surface";
import { seedWorkbenchChannel } from "../helpers/seed-collection";
import { performMcpUpload } from "@/lib/files/mcp-upload";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { closeQueueConnections } from "@/lib/queue/queues";
import { materializeCsvFromS3, runQuery } from "@/lib/files/tabular/duckdb";
import { POST as mcpRoutePost } from "@/app/mcp/runtime/[channelRef]/route";
// Side-effect: register the bundled file-workbench template.
import "@/mcp-templates";

import { buildFileRef, parseFileRef } from "@/lib/mcp/tools/session-files/file-ref";
import { mintTestWorkspace } from "../helpers/workspace";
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
    sql`TRUNCATE service, service_channel, service_collection, api_key, api_key_collection, collection, embedding_model, embedding_cache, completion_model, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, uploaded_file, staged_file, workspace RESTART IDENTITY CASCADE`,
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
  // Collection-less service channel: its id is the surface identity, its own
  // grant is the wire bearer (the runtime tightening), its ref the wire URL.
  const { surface, grant, channel } = await seedWorkbenchChannel(slug);
  const server = {
    ...surface,
    mcpBearerToken: grant.cleartext,
    channelRef: channel.channelRef,
  };
  return { server, model, cred, chatModelRow };
}

async function connectedClient(
  mcpServerId: string,
  slug: string,
  sessionId: string | undefined,
  toolDeps?: Parameters<typeof createMcpServerInstance>[0]["toolDeps"],
) {
  const models = await resolveDeploymentRuntimeModels();
  const server = await createMcpServerInstance({
    mcpServerId,
    ctx: {
      mcpServerId,
      mcpServerSlug: slug,
      publicBaseUrl: "http://localhost:3001",
      caller: null,
    },
    access: {
      apiKeyId: "11111111-1111-1111-1111-111111111111",
      identity: null,
      keyCeiling: { collectionIds: [], capabilities: ["file_workbench"] },
    },
    resolveTools: runtimeToolResolver(models),
    exposureSettings: { modes: ["flat"], pinned: [] },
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
  server: { id: string; slug: string },
  sessionId: string,
  filename = "people.csv",
  body = CSV_FIXTURE,
) {
  // Mint a workspace bound to the transport session — tool calls made with
  // the same `Mcp-Session-Id` resolve it via origin-session continuity.
  const workspaceId = await mintTestWorkspace({
    mcpServerId: server.id,
    originMcpSessionId: sessionId,
  });
  const file = new File([body], filename, { type: "text/csv" });
  const upload = await performMcpUpload(server, workspaceId, file);
  // The tabular ingest path doesn't touch the embedder; no need to inject one.
  await processFileIngest(uuidOf(upload.file_id));
  return upload;
}

/**
 * Build a 2-sheet XLSX in memory using ExcelJS so the test owns its
 * fixture (no checked-in binary). Sheet "Employees" + sheet "Departments".
 */
async function makeTwoSheetXlsx(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  const empl = wb.addWorksheet("Employees");
  empl.addRow(["name", "department", "salary"]);
  empl.addRow(["Alice", "Engineering", 90000]);
  empl.addRow(["Bob", "Engineering", 85000]);
  empl.addRow(["Carol", "Sales", 70000]);
  empl.addRow(["Dave", "Sales", 72000]);
  empl.addRow(["Eve", "Marketing", 68000]);

  const dept = wb.addWorksheet("Departments");
  dept.addRow(["department", "headcount"]);
  dept.addRow(["Engineering", 2]);
  dept.addRow(["Sales", 2]);
  dept.addRow(["Marketing", 1]);

  const buf = await wb.xlsx.writeBuffer();
  return Buffer.from(buf as ArrayBuffer);
}

const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

async function uploadXlsx(
  server: { id: string; slug: string },
  sessionId: string,
  filename = "report.xlsx",
) {
  const workspaceId = await mintTestWorkspace({
    mcpServerId: server.id,
    originMcpSessionId: sessionId,
  });
  const bytes = await makeTwoSheetXlsx();
  const file = new File([new Uint8Array(bytes)], filename, { type: XLSX_MIME });
  const upload = await performMcpUpload(server, workspaceId, file);
  await processFileIngest(uuidOf(upload.file_id));
  return upload;
}

describe("file-workbench tabular (Phase 1: CSV)", () => {
  it("registers inspect_table + query_table + assert_table alongside the existing tools", async () => {
    const { server } = await setupServer("workbench-tab-tools");
    const { client } = await connectedClient(server.id, server.slug, "session-tools");
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name).sort()).toEqual([
      "ask_user",
      "assert_table",
      "delete_file",
      "get_chat_grounding",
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
    const upload = await uploadCsv(server, sessionId);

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
    const upload = await uploadCsv(server, sessionId);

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
        columns: Array<{
          name: string;
          type: string;
          profile?: { distinctCount: number; values?: string[]; min?: string; max?: string };
        }>;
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

    // Per-column value profile: low-cardinality columns enumerate exact
    // distinct values (sorted), so the model never has to fire SELECT DISTINCT.
    const byName = Object.fromEntries(parsed.sheet.columns.map((c) => [c.name, c]));
    expect(byName.department!.profile).toEqual({
      distinctCount: 3,
      values: ["Engineering", "Marketing", "Sales"],
    });
    expect(byName.name!.profile?.distinctCount).toBe(5);
    expect(byName.name!.profile?.values).toEqual(["Alice", "Bob", "Carol", "Dave", "Eve"]);
    // Numeric column under the enumerate threshold: values, numerically sorted.
    expect(byName.salary!.profile?.distinctCount).toBe(5);
    expect(byName.salary!.profile?.values).toEqual(["68000", "70000", "72000", "85000", "90000"]);
  });

  it("query_table: COUNT(*) returns the row count", async () => {
    const { server } = await setupServer("workbench-tab-count");
    const sessionId = "session-count";
    const upload = await uploadCsv(server, sessionId);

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

  it("query_table: clean CSV reports full coverage (parsed_rows, rejected_rows: 0)", async () => {
    const { server } = await setupServer("workbench-tab-cov-clean");
    const sessionId = "session-cov-clean";
    const upload = await uploadCsv(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "query_table",
      arguments: { file_id: upload.file_id, sql: "SELECT COUNT(*) AS n FROM t" },
    });
    const parsed = JSON.parse(textPayload(result)) as {
      parsed_rows: number;
      rejected_rows: number;
    };
    expect(parsed.parsed_rows).toBe(5);
    expect(parsed.rejected_rows).toBe(0);
  });

  it("query_table + inspect_table: malformed CSV lines are skipped and reported, not fatal", async () => {
    // A structurally bad line (wrong column count) would previously fail the
    // whole scan; with store_rejects it is skipped and surfaced as coverage so
    // the model can qualify its answer instead of silently treating the
    // parsed subset as the whole file.
    const messy = [
      "name,salary",
      "Alice,100",
      "Bob,200,EXTRA,EXTRA", // 4 columns on a 2-column file → rejected
      "Carol,300",
    ].join("\n");
    const { server } = await setupServer("workbench-tab-cov-messy");
    const sessionId = "session-cov-messy";
    const upload = await uploadCsv(server, sessionId, "messy.csv", messy);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "query_table",
      arguments: { file_id: upload.file_id, sql: "SELECT COUNT(*) AS n FROM t" },
    });
    const ok = result as CallToolText;
    expect(ok.isError).toBeFalsy();
    const parsed = JSON.parse(textPayload(ok)) as {
      rows: unknown[][];
      parsed_rows: number;
      rejected_rows: number;
    };
    expect(Number(parsed.rows[0]![0])).toBe(2);
    expect(parsed.parsed_rows).toBe(2);
    expect(parsed.rejected_rows).toBe(1);

    // The ingest path recorded the same coverage into tabular_metadata.
    const inspect = await client.callTool({
      name: "inspect_table",
      arguments: { file_id: upload.file_id },
    });
    const meta = JSON.parse(textPayload(inspect)) as {
      sheet: { row_count: number; rejected_rows?: number };
    };
    expect(meta.sheet.row_count).toBe(2);
    expect(meta.sheet.rejected_rows).toBe(1);
  });

  it("query_table: SUM + GROUP BY returns the expected aggregate", async () => {
    const { server } = await setupServer("workbench-tab-agg");
    const sessionId = "session-agg";
    const upload = await uploadCsv(server, sessionId);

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

  it("query_table: tolerates a trailing semicolon (LLMs habitually add one)", async () => {
    // Without server-side stripping, the row-limiter wrapper
    // `SELECT * FROM (<sql>) AS _user_q LIMIT 501` turns a trailing `;`
    // into a parse error and the model retries without it — producing a
    // duplicate tool-call card in the trace.
    const { server } = await setupServer("workbench-tab-semi");
    const sessionId = "session-semi";
    const upload = await uploadCsv(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "query_table",
      arguments: { file_id: upload.file_id, sql: "SELECT COUNT(*) AS n FROM t;" },
    });
    const ok = result as CallToolText;
    expect(ok.isError).toBeFalsy();
    const parsed = JSON.parse(textPayload(ok)) as { columns: string[]; rows: unknown[][] };
    expect(parsed.columns).toEqual(["n"]);
    expect(Number(parsed.rows[0]![0])).toBe(5);
  });

  it("query_table: explain=true returns the plan with estimated cardinality, without executing", async () => {
    const { server } = await setupServer("workbench-tab-explain");
    const sessionId = "session-explain";
    const upload = await uploadCsv(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "query_table",
      arguments: {
        file_id: upload.file_id,
        sql: "SELECT department, SUM(salary) FROM t GROUP BY 1",
        explain: true,
      },
    });
    const ok = result as CallToolText;
    expect(ok.isError).toBeFalsy();
    const parsed = JSON.parse(textPayload(ok)) as {
      explain: string;
      parsed_rows: number;
      rejected_rows: number;
    };
    // A physical plan, not result rows: mentions the aggregate operator and
    // DuckDB's estimated cardinality annotation ("~N rows").
    expect(parsed.explain).toMatch(/AGGREGATE/i);
    expect(parsed.explain).toMatch(/~\d+ rows/i);
    expect(parsed.parsed_rows).toBe(5);
    expect(parsed.rejected_rows).toBe(0);
  });

  it("query_table: DuckDB errors surface verbatim so the LLM can self-correct", async () => {
    const { server } = await setupServer("workbench-tab-err");
    const sessionId = "session-err";
    const upload = await uploadCsv(server, sessionId);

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

  it("assert_table: runs every check and reports pass/fail with the failing value or error", async () => {
    const { server } = await setupServer("workbench-tab-assert");
    const sessionId = "session-assert";
    const upload = await uploadCsv(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "assert_table",
      arguments: {
        file_id: upload.file_id,
        checks: [
          { name: "five rows", sql: "SELECT COUNT(*) = 5 FROM t" },
          { name: "no null salaries", sql: "SELECT COUNT(*) = 0 FROM t WHERE salary IS NULL" },
          { name: "wrong total", sql: "SELECT SUM(salary) = 1 FROM t" },
          { name: "broken sql", sql: "SELECT nonexistent_column FROM t" },
        ],
      },
    });
    const ok = result as CallToolText;
    expect(ok.isError).toBeFalsy();
    const parsed = JSON.parse(textPayload(ok)) as {
      checks: Array<{ name: string; passed: boolean; value?: unknown; error?: string }>;
      passed: number;
      failed: number;
      all_passed: boolean;
    };
    expect(parsed.checks.map((c) => [c.name, c.passed])).toEqual([
      ["five rows", true],
      ["no null salaries", true],
      ["wrong total", false],
      ["broken sql", false],
    ]);
    // A failing comparison reports the actual value; a broken check reports the error.
    expect(parsed.checks[2]!.value).toBe(false);
    expect(parsed.checks[3]!.error).toMatch(/nonexistent_column/i);
    expect(parsed.passed).toBe(2);
    expect(parsed.failed).toBe(2);
    expect(parsed.all_passed).toBe(false);
  });

  it("assert_table: a NULL first cell fails the check (aggregate over zero rows)", async () => {
    const { server } = await setupServer("workbench-tab-assert-null");
    const sessionId = "session-assert-null";
    const upload = await uploadCsv(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "assert_table",
      arguments: {
        file_id: upload.file_id,
        checks: [
          // SUM over an empty filter is NULL — must read as failed, not passed.
          { name: "null aggregate", sql: "SELECT SUM(salary) = 0 FROM t WHERE 1 = 0" },
        ],
      },
    });
    const parsed = JSON.parse(textPayload(result)) as {
      checks: Array<{ name: string; passed: boolean; value?: unknown }>;
      all_passed: boolean;
    };
    expect(parsed.checks[0]!.passed).toBe(false);
    expect(parsed.checks[0]!.value).toBeNull();
    expect(parsed.all_passed).toBe(false);
  });

  it("assert_table: without a session, a workspace-scoped file is invisible (forbidden)", async () => {
    const { server } = await setupServer("workbench-tab-assert-nosession");
    const upload = await uploadCsv(server, "session-assert-owner");

    // No session ⇒ no workspace resolves ⇒ only host-scoped files visible.
    const { client } = await connectedClient(server.id, server.slug, undefined);
    const result = (await client.callTool({
      name: "assert_table",
      arguments: {
        file_id: upload.file_id,
        checks: [{ name: "any", sql: "SELECT true" }],
      },
    })) as CallToolText;
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text ?? "").toMatch(/forbidden, expired, or unknown file/);
  });

  it("qa: rejects a tabular file_id with a pointer to query_table", async () => {
    const { server } = await setupServer("workbench-tab-qa-reject");
    const sessionId = "session-qa-reject";
    const upload = await uploadCsv(server, sessionId);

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
    const upload = await uploadCsv(server, sessionId);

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
    const workspaceId = await mintTestWorkspace({
      mcpServerId: server.id,
      originMcpSessionId: sessionId,
    });
    const textFile = new File(["plain content"], "notes.txt", { type: "text/plain" });
    const upload = await performMcpUpload(server, workspaceId, textFile);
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
    const upload = await uploadCsv(server, sessionA);

    const { client } = await connectedClient(server.id, server.slug, sessionB);
    const result = await client.callTool({
      name: "inspect_table",
      arguments: { file_id: upload.file_id },
    });
    const errored = result as CallToolText;
    expect(errored.isError).toBe(true);
    expect(errored.content[0]?.text ?? "").toMatch(/forbidden|expired|not-yet-ready/);
  });

  it("query_table: without a session, a workspace-scoped file is invisible (forbidden)", async () => {
    const { server } = await setupServer("workbench-tab-no-session");
    const sessionId = "session-real";
    const upload = await uploadCsv(server, sessionId);

    // No session ⇒ no workspace resolves ⇒ the workspace-scoped CSV reads as
    // forbidden/unknown, not a "session required" transport error.
    const { client } = await connectedClient(server.id, server.slug, undefined);
    const result = await client.callTool({
      name: "query_table",
      arguments: { file_id: upload.file_id, sql: "SELECT 1" },
    });
    const errored = result as CallToolText;
    expect(errored.isError).toBe(true);
    expect(errored.content[0]?.text ?? "").toMatch(/forbidden, expired, or unknown file/);
  });

  it("query_table: two sequential calls in the same session against the same file both succeed", async () => {
    // Reproduces the in-prod scenario where a user asks a follow-up question
    // and the second query_table call fails with "forbidden/expired". The
    // session_id stays the same; the row is still ready + tabular_metadata
    // populated; expiresAt is still in the future. Both calls must succeed.
    const { server } = await setupServer("workbench-tab-twice");
    const sessionId = "session-twice";
    const upload = await uploadCsv(server, sessionId);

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
    // The real-world scenario: an upstream host persists the Mcp-Session-Id
    // on its chat-session row. After a knowledge-server restart, the
    // in-memory SESSIONS map is empty, but the host replays the old id on
    // the next tool call. The reconstitute path must handle the request in
    // stateless mode bound to that id, not 400.
    //
    // We drive the actual route handler (`POST /mcp/[slug]/route.ts`) with
    // a constructed Request — without going through `initialize` first.
    const { server } = await setupServer("workbench-tab-restart");
    const sessionId = "persisted-session-id-from-host-chat";

    // 1. Upload + ingest under that exact session id, using the same
    //    service helpers a host would use (this binds the file to the
    //    session).
    const upload = await uploadCsv(server, sessionId);

    // 2. Build a tools/call request directly against the route — no
    //    initialize, no SESSIONS entry. This is what the host's first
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
    const req = new Request(`http://localhost:3001/mcp/runtime/${server.channelRef}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${server.mcpBearerToken}`,
        "mcp-session-id": sessionId,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify(jsonRpc),
    });

    const res = await mcpRoutePost(req, {
      params: Promise.resolve({ channelRef: server.channelRef }),
    });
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
    const req = new Request(`http://localhost:3001/mcp/runtime/${server.channelRef}`, {
      method: "POST",
      headers: {
        authorization: `Bearer ${server.mcpBearerToken}`,
        "mcp-session-id": "../../../etc/passwd",
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    const res = await mcpRoutePost(req, {
      params: Promise.resolve({ channelRef: server.channelRef }),
    });
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: string };
    expect(body.error).toMatch(/invalid Mcp-Session-Id/i);
  });

  // -------------------------------------------------------------------
  // Sandbox: query_table must be read-only and unable to reach the host
  // filesystem / network. Every test uploads a real CSV first so we know
  // the legitimate path still works, then verifies a malicious variant is
  // rejected by the structural gate (single SELECT/EXPLAIN) or by the
  // per-connection filesystem lockdown.
  // -------------------------------------------------------------------

  it("sandbox: rejects multi-statement SQL with a clear LLM-facing message", async () => {
    const { server } = await setupServer("workbench-sandbox-multi");
    const sessionId = "session-sandbox-multi";
    const upload = await uploadCsv(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "query_table",
      arguments: {
        file_id: upload.file_id,
        sql: "SELECT 1 AS a; DROP TABLE t",
      },
    });
    const errored = result as CallToolText;
    expect(errored.isError).toBe(true);
    const parsed = JSON.parse(textPayload(errored)) as { error: string };
    expect(parsed.error).toMatch(/exactly one statement/i);
  });

  it("sandbox: rejects non-SELECT statements (DROP) up front", async () => {
    const { server } = await setupServer("workbench-sandbox-drop");
    const sessionId = "session-sandbox-drop";
    const upload = await uploadCsv(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "query_table",
      arguments: { file_id: upload.file_id, sql: "DROP TABLE t" },
    });
    const errored = result as CallToolText;
    expect(errored.isError).toBe(true);
    const parsed = JSON.parse(textPayload(errored)) as { error: string };
    expect(parsed.error).toMatch(/read-only|SELECT/i);
  });

  it("sandbox: rejects INSTALL / LOAD (cannot bring in extensions to escape)", async () => {
    const { server } = await setupServer("workbench-sandbox-install");
    const sessionId = "session-sandbox-install";
    const upload = await uploadCsv(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "query_table",
      arguments: { file_id: upload.file_id, sql: "INSTALL httpfs" },
    });
    const errored = result as CallToolText;
    expect(errored.isError).toBe(true);
    const parsed = JSON.parse(textPayload(errored)) as { error: string };
    expect(parsed.error).toMatch(/read-only|SELECT|one statement/i);
  });

  it("sandbox: blocks read_csv_auto against an arbitrary host path", async () => {
    const { server } = await setupServer("workbench-sandbox-readcsv");
    const sessionId = "session-sandbox-readcsv";
    const upload = await uploadCsv(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    // Even though this is a SELECT (structurally allowed), the
    // disabled_filesystems lockdown must prevent it from reading anything
    // outside the in-memory `t` table.
    const result = await client.callTool({
      name: "query_table",
      arguments: {
        file_id: upload.file_id,
        sql: "SELECT * FROM read_csv_auto('/etc/passwd')",
      },
    });
    const errored = result as CallToolText;
    expect(errored.isError).toBe(true);
    const parsed = JSON.parse(textPayload(errored)) as { error: string };
    // DuckDB's message when a filesystem is disabled mentions the
    // filesystem name explicitly. Tolerate either spelling.
    expect(parsed.error).toMatch(/disabled|LocalFileSystem|filesystem/i);
  });

  it("sandbox: blocks COPY ... TO writing a file even inside a SELECT-wrapped form", async () => {
    // `COPY ... TO` is statement type COPY, which fails the SELECT-only
    // gate. (A SELECT-wrapped subquery can't contain a COPY.) This pins
    // the rejection so a future refactor that loosens the gate can't
    // silently regress.
    const { server } = await setupServer("workbench-sandbox-copy");
    const sessionId = "session-sandbox-copy";
    const upload = await uploadCsv(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "query_table",
      arguments: {
        file_id: upload.file_id,
        sql: "COPY (SELECT * FROM t) TO '/tmp/ladan-leak.csv'",
      },
    });
    const errored = result as CallToolText;
    expect(errored.isError).toBe(true);
    const parsed = JSON.parse(textPayload(errored)) as { error: string };
    expect(parsed.error).toMatch(/read-only|SELECT/i);
  });

  it("sandbox: a normal SELECT after a rejected one still works (lockdown is per-connection)", async () => {
    // The per-call connection is closed in `finally`, so filesystem
    // lockdown can't leak into the next query. Confirm by running an
    // arbitrary-path read (rejected → lockdown for that connection), then
    // a normal aggregate on a fresh call.
    const { server } = await setupServer("workbench-sandbox-after");
    const sessionId = "session-sandbox-after";
    const upload = await uploadCsv(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const bad = await client.callTool({
      name: "query_table",
      arguments: {
        file_id: upload.file_id,
        sql: "SELECT * FROM read_csv_auto('/etc/hostname')",
      },
    });
    expect((bad as CallToolText).isError).toBe(true);

    const good = await client.callTool({
      name: "query_table",
      arguments: { file_id: upload.file_id, sql: "SELECT COUNT(*) AS n FROM t" },
    });
    expect((good as CallToolText).isError).toBeFalsy();
    const parsed = JSON.parse(textPayload(good)) as { rows: unknown[][] };
    expect(Number(parsed.rows[0]![0])).toBe(5);
  });

  it("sandbox: runaway query is interrupted by the timeout (short timeoutMs)", async () => {
    // DuckDB pushes LIMIT into recursive CTEs and range scans, so naive
    // bombs short-circuit. A scalar aggregate (single output row) defeats
    // limit push-down because the LIMIT 501 wrapping can't reduce work.
    // 200M iterations of `range % 1000` on threads=1 takes several seconds
    // — long enough to confidently trip a 500ms timeout.
    const { server } = await setupServer("workbench-sandbox-timeout");
    const sessionId = "session-sandbox-timeout";
    const upload = await uploadCsv(server, sessionId);
    const [row] = await db
      .select({ storageKey: uploadedFile.storageKey })
      .from(uploadedFile)
      .where(eq(uploadedFile.id, uuidOf(upload.file_id)));
    const csvPath = await materializeCsvFromS3(row!.storageKey);

    const start = Date.now();
    let caught: unknown;
    try {
      await runQuery({
        csvPath,
        sql: "SELECT SUM(range % 1000) AS s FROM range(0, 2000000000)",
        timeoutMs: 500,
      });
    } catch (err) {
      caught = err;
    }
    const elapsed = Date.now() - start;
    expect(caught).toBeDefined();
    expect((caught as Error).message).toMatch(/timeout|exceeded/i);
    expect(elapsed).toBeLessThan(5000); // budget + interrupt latency
  });

  it("sandbox: a normal SELECT after a timeout-killed query still works", async () => {
    // Throwaway-instance isolation property: a killed query in one call
    // can't leave the next call's DB in a bad state.
    const { server } = await setupServer("workbench-sandbox-after-timeout");
    const sessionId = "session-sandbox-after-timeout";
    const upload = await uploadCsv(server, sessionId);
    const [row] = await db
      .select({ storageKey: uploadedFile.storageKey })
      .from(uploadedFile)
      .where(eq(uploadedFile.id, uuidOf(upload.file_id)));
    const csvPath = await materializeCsvFromS3(row!.storageKey);

    let firstErrored = false;
    try {
      await runQuery({
        csvPath,
        sql: "SELECT SUM(range % 1000) AS s FROM range(0, 2000000000)",
        timeoutMs: 300,
      });
    } catch {
      firstErrored = true;
    }
    expect(firstErrored).toBe(true);

    const result = await runQuery({
      csvPath,
      sql: "SELECT COUNT(*) AS n FROM t",
    });
    expect(Number(result.rows[0]![0])).toBe(5);
  });

  it("sandbox: memory-bomb query hits memory_limit and errors cleanly", async () => {
    // Force full materialization via array_agg so LIMIT can't push down
    // and TopN optimization doesn't apply. 50M bigints in a single array
    // = ~400MB raw + overhead, well above the 256MB memory_limit.
    const { server } = await setupServer("workbench-sandbox-membomb");
    const sessionId = "session-sandbox-membomb";
    const upload = await uploadCsv(server, sessionId);
    const [row] = await db
      .select({ storageKey: uploadedFile.storageKey })
      .from(uploadedFile)
      .where(eq(uploadedFile.id, uuidOf(upload.file_id)));
    const csvPath = await materializeCsvFromS3(row!.storageKey);

    let caught: unknown;
    try {
      await runQuery({
        csvPath,
        sql: "SELECT array_agg(range) AS arr FROM range(0, 50000000)",
        // Generous timeout so we get the memory error not a timeout error.
        timeoutMs: 30_000,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect((caught as Error).message).toMatch(/memory|out of memory|256MB|OOM/i);
  });

  it("sandbox: memoryMb knob drives memory_limit (a small bomb trips a low limit)", async () => {
    // Proves the FILE_WORKBENCH_QUERY_* limits actually feed the SET barrage:
    // ~10M bigints (~80MB materialized) sit well under the 256MB default but
    // must blow a 32MB cap. If the knob weren't wired, this would pass.
    const { server } = await setupServer("workbench-sandbox-memknob");
    const sessionId = "session-sandbox-memknob";
    const upload = await uploadCsv(server, sessionId);
    const [row] = await db
      .select({ storageKey: uploadedFile.storageKey })
      .from(uploadedFile)
      .where(eq(uploadedFile.id, uuidOf(upload.file_id)));
    const csvPath = await materializeCsvFromS3(row!.storageKey);

    let caught: unknown;
    try {
      await runQuery({
        csvPath,
        sql: "SELECT array_agg(range) AS arr FROM range(0, 10000000)",
        memoryMb: 32,
        timeoutMs: 30_000,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    expect((caught as Error).message).toMatch(/memory|out of memory|OOM/i);
  });

  it("sandbox: lock_configuration prevents post-lock SET (engine-level verification)", async () => {
    // Direct engine-level test: confirm that after our SET barrage runs,
    // any subsequent SET in the same connection is rejected. This is the
    // defense-in-depth guarantee if a future bypass smuggled SET past the
    // statement-type gate.
    const { server } = await setupServer("workbench-sandbox-lock");
    const sessionId = "session-sandbox-lock";
    const upload = await uploadCsv(server, sessionId);
    const [row] = await db
      .select({ storageKey: uploadedFile.storageKey })
      .from(uploadedFile)
      .where(eq(uploadedFile.id, uuidOf(upload.file_id)));
    const csvPath = await materializeCsvFromS3(row!.storageKey);

    // A user SQL that's structurally a SELECT but tries to do something
    // banned at execution: read an external file under the post-lock state.
    // The statement-type gate passes (it's a SELECT); enable_external_access
    // = false (locked) must reject at execution. Two-for-one: covers the
    // lockdown AND verifies lock_configuration didn't break legitimate
    // queries.
    let caught: unknown;
    try {
      await runQuery({
        csvPath,
        sql: "SELECT * FROM read_csv_auto('/etc/hostname')",
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    // enable_external_access = false error message mentions "external" or
    // the access type; tolerate variants.
    expect((caught as Error).message).toMatch(
      /external|access|disabled|filesystem|no such file|not found/i,
    );

    // And a normal SELECT against `t` still works — lock didn't damage
    // legitimate queries.
    const ok = await runQuery({ csvPath, sql: "SELECT COUNT(*) AS n FROM t" });
    expect(Number(ok.rows[0]![0])).toBe(5);
  });

  it("sandbox: EXPLAIN is rejected (would break the row-limit wrapper)", async () => {
    // EXPLAIN is genuinely read-only, but our `SELECT * FROM (<user>) ...`
    // wrapper can't subquery into it. Rather than special-case the wrap,
    // we keep the surface narrow: SELECT-only. If real demand for plan
    // inspection appears, swap to a "skip the wrap for EXPLAIN" branch.
    const { server } = await setupServer("workbench-sandbox-explain");
    const sessionId = "session-sandbox-explain";
    const upload = await uploadCsv(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "query_table",
      arguments: { file_id: upload.file_id, sql: "EXPLAIN SELECT * FROM t" },
    });
    const errored = result as CallToolText;
    expect(errored.isError).toBe(true);
    const parsed = JSON.parse(textPayload(errored)) as { error: string };
    expect(parsed.error).toMatch(/read-only|SELECT/i);
  });

  // -------------------------------------------------------------------
  // Phase 2: XLSX — multi-sheet workbooks via ExcelJS → per-sheet CSV
  // -------------------------------------------------------------------

  it("xlsx ingest: produces one TabularMetadata sheet per non-empty worksheet", async () => {
    const { server } = await setupServer("workbench-xlsx-ingest");
    const sessionId = "session-xlsx-ingest";
    const upload = await uploadXlsx(server, sessionId);

    const [row] = await db
      .select()
      .from(uploadedFile)
      .where(eq(uploadedFile.id, uuidOf(upload.file_id)));
    expect(row?.status).toBe("ready");
    expect(row?.tabularMetadata?.kind).toBe("xlsx");
    expect(row?.tabularMetadata?.sheets).toHaveLength(2);

    const employees = row!.tabularMetadata!.sheets[0]!;
    expect(employees.name).toBe("Employees");
    expect(employees.columns.map((c) => c.name)).toEqual(["name", "department", "salary"]);
    expect(employees.rowCount).toBe(5);
    expect(employees.sheetStorageKey).toMatch(/\/sheets\/0-employees\.csv$/);

    const departments = row!.tabularMetadata!.sheets[1]!;
    expect(departments.name).toBe("Departments");
    expect(departments.columns.map((c) => c.name)).toEqual(["department", "headcount"]);
    expect(departments.rowCount).toBe(3);
    expect(departments.sheetStorageKey).toMatch(/\/sheets\/1-departments\.csv$/);
  });

  it("inspect_table on xlsx: defaults to the first sheet when `sheet` is omitted", async () => {
    const { server } = await setupServer("workbench-xlsx-inspect-default");
    const sessionId = "session-xlsx-inspect-default";
    const upload = await uploadXlsx(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "inspect_table",
      arguments: { file_id: upload.file_id },
    });
    const parsed = JSON.parse(textPayload(result)) as {
      kind: string;
      sheet: { name: string; row_count: number };
      available_sheets: string[];
    };
    expect(parsed.kind).toBe("xlsx");
    expect(parsed.sheet.name).toBe("Employees");
    expect(parsed.sheet.row_count).toBe(5);
    expect(parsed.available_sheets).toEqual(["Employees", "Departments"]);
  });

  it("inspect_table on xlsx: returns the requested sheet when `sheet` is supplied", async () => {
    const { server } = await setupServer("workbench-xlsx-inspect-named");
    const sessionId = "session-xlsx-inspect-named";
    const upload = await uploadXlsx(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "inspect_table",
      arguments: { file_id: upload.file_id, sheet: "Departments" },
    });
    const parsed = JSON.parse(textPayload(result)) as {
      sheet: { name: string; row_count: number; columns: Array<{ name: string }> };
    };
    expect(parsed.sheet.name).toBe("Departments");
    expect(parsed.sheet.columns.map((c) => c.name)).toEqual(["department", "headcount"]);
    expect(parsed.sheet.row_count).toBe(3);
  });

  it("query_table on xlsx: honors `sheet` arg, queries the right per-sheet CSV", async () => {
    const { server } = await setupServer("workbench-xlsx-query-sheet");
    const sessionId = "session-xlsx-query-sheet";
    const upload = await uploadXlsx(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);

    // Default sheet (Employees) — aggregate salaries by department.
    const r1 = await client.callTool({
      name: "query_table",
      arguments: {
        file_id: upload.file_id,
        sql: "SELECT department, SUM(salary) AS total FROM t GROUP BY 1 ORDER BY 2 DESC",
      },
    });
    const p1 = JSON.parse(textPayload(r1)) as { rows: unknown[][] };
    expect(p1.rows[0]![0]).toBe("Engineering");
    expect(Number(p1.rows[0]![1])).toBe(175000);

    // Explicit Departments sheet — sum the headcount.
    const r2 = await client.callTool({
      name: "query_table",
      arguments: {
        file_id: upload.file_id,
        sheet: "Departments",
        sql: "SELECT SUM(headcount) AS total FROM t",
      },
    });
    const p2 = JSON.parse(textPayload(r2)) as { rows: unknown[][] };
    expect(Number(p2.rows[0]![0])).toBe(5);
  });

  it("query_table on xlsx: unknown sheet errors with the available list", async () => {
    const { server } = await setupServer("workbench-xlsx-bad-sheet");
    const sessionId = "session-xlsx-bad-sheet";
    const upload = await uploadXlsx(server, sessionId);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "query_table",
      arguments: { file_id: upload.file_id, sheet: "Ghosts", sql: "SELECT 1" },
    });
    const errored = result as CallToolText;
    expect(errored.isError).toBe(true);
    const text = errored.content[0]?.text ?? "";
    expect(text).toMatch(/Ghosts/);
    expect(text).toMatch(/Employees/);
    expect(text).toMatch(/Departments/);
  });

  it("file_id helper: composite shape for csv preserves the .csv extension", async () => {
    const { server } = await setupServer("workbench-tab-slug");
    const sessionId = "session-slug";
    const upload = await uploadCsv(server, sessionId, "Q4 Sales Report.csv");
    expect(upload.file_id).toMatch(/^q4-sales-report\.csv#[0-9a-f-]{36}$/);
    expect(buildFileRef(uuidOf(upload.file_id), "Q4 Sales Report.csv")).toBe(upload.file_id);
  });
});

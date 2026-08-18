/**
 * file-workbench under code mode — the cohesive flow:
 *
 * Connecting at code exposure (the wire's `?tools=code`) collapses the file-workbench tool surface
 * to the two code-mode meta-tools (`search_docs` + `run_code`). The model then
 * writes ONE `run_code` program that orchestrates the file tools via the
 * `codemode.*` API — here it inspects a tabular file, runs an aggregate SQL via
 * `codemode.query_table` (DuckDB does the heavy lifting), and post-processes the
 * small result set in QuickJS, returning only the reduced answer.
 *
 * This proves two things the flat-mode tabular suite and the InMemoryTransport
 * exposure-toggle test don't:
 *   1. DuckDB query execution works when driven from inside the QuickJS sandbox
 *      (member-handler dispatch + JSON bridge round-trip of columns/rows).
 *   2. The MCP `extra` (incl. `sessionId`) is forwarded into the member handler,
 *      so the session-scoped file authorization still holds inside `run_code` —
 *      a different session cannot reach another session's file.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { resolveDeploymentRuntimeModels } from "@/lib/runtime/policy";
import { runtimeToolResolver } from "@/lib/runtime/surface";
import { seedWorkbenchChannel } from "../helpers/seed-collection";
import { performMcpUpload } from "@/lib/files/mcp-upload";
import { mintTestWorkspace } from "../helpers/workspace";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { closeQueueConnections } from "@/lib/queue/queues";
import { parseFileRef } from "@/lib/mcp/tools/session-files/file-ref";
// Side-effect: register the bundled file-workbench template.
import "@/mcp-templates";

const DIM = 1536;

const CSV_FIXTURE = [
  "name,department,salary",
  "Alice,Engineering,90000",
  "Bob,Engineering,85000",
  "Carol,Sales,70000",
  "Dave,Sales,72000",
  "Eve,Marketing,68000",
].join("\n");

function uuidOf(fileId: string): string {
  return parseFileRef(fileId).uuid;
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
  await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: DIM,
  });
  await createCompletionModel({
    name: `${slug}-chat`,
    providerCredentialId: cred.id,
    modelName: "gpt-4o-mini",
  });
  // Collection-less service channel — the runtime generation's workbench.
  const { surface } = await seedWorkbenchChannel(slug);
  return surface;
}

/** Connect a code-mode client (exposure `["code"]`) with a session. */
async function codeModeClient(serverId: string, slug: string, sessionId: string | undefined) {
  const models = await resolveDeploymentRuntimeModels();
  const instance = await createMcpServerInstance({
    mcpServerId: serverId,
    ctx: {
      mcpServerId: serverId,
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
    exposureSettings: { modes: ["code"], pinned: [] },
    exposure: ["code"],
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  if (sessionId) serverTransport.sessionId = sessionId;
  await instance.connect(serverTransport);
  const client = new Client({ name: "codemode-test", version: "1.0.0" });
  await client.connect(clientTransport);
  return client;
}

async function uploadCsv(server: { id: string; slug: string }, sessionId: string) {
  const workspaceId = await mintTestWorkspace({
    mcpServerId: server.id,
    originMcpSessionId: sessionId,
  });
  const file = new File([CSV_FIXTURE], "people.csv", { type: "text/csv" });
  const upload = await performMcpUpload(server, workspaceId, file);
  await processFileIngest(uuidOf(upload.file_id));
  return upload;
}

describe("file-workbench under code mode (cohesive flow)", () => {
  it("collapses the tool surface to search_docs + run_code", async () => {
    const server = await setupServer("fw-code-surface");
    const client = await codeModeClient(server.id, server.slug, "session-surface");
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toEqual(expect.arrayContaining(["search_docs", "run_code"]));
    expect(names).not.toContain("query_table");
    expect(names).not.toContain("inspect_table");
    await client.close();
  });

  it("run_code drives codemode.query_table + post-processes the result in JS", async () => {
    const server = await setupServer("fw-code-query");
    const sessionId = "session-code-query";
    const upload = await uploadCsv(server, sessionId);
    const client = await codeModeClient(server.id, server.slug, sessionId);

    // One program: inspect, run a GROUP BY aggregate via DuckDB, then reduce in
    // JS to the single top department — only the answer crosses back.
    const code = `
      const meta = await codemode.inspect_table({ file_id: ${JSON.stringify(upload.file_id)} });
      const rows = await codemode.query_table({
        file_id: ${JSON.stringify(upload.file_id)},
        sql: "SELECT department, AVG(salary) AS avg_salary FROM t GROUP BY department",
      });
      const idx = rows.columns.indexOf("avg_salary");
      const deptIdx = rows.columns.indexOf("department");
      const top = rows.rows
        .map((r) => ({ department: r[deptIdx], avg: Number(r[idx]) }))
        .sort((a, b) => b.avg - a.avg)[0];
      return { columns: meta.sheet.columns.length, top };
    `;
    const result = await client.callTool({ name: "run_code", arguments: { code } });
    expect((result as CallToolText).isError ?? false).toBe(false);
    const parsed = JSON.parse(textPayload(result)) as {
      columns: number;
      top: { department: string; avg: number };
    };
    expect(parsed.columns).toBe(3);
    expect(parsed.top.department).toBe("Engineering");
    expect(parsed.top.avg).toBe(87500);
    await client.close();
  });

  it("enforces session-scoped file auth inside run_code (extra.sessionId is forwarded)", async () => {
    const server = await setupServer("fw-code-iso");
    const upload = await uploadCsv(server, "session-owner");
    // A different session must not reach the owner's file from inside run_code.
    const intruder = await codeModeClient(server.id, server.slug, "session-intruder");
    const code = `
      const rows = await codemode.query_table({
        file_id: ${JSON.stringify(upload.file_id)},
        sql: "SELECT COUNT(*) AS n FROM t",
      });
      return rows.rows;
    `;
    const result = await intruder.callTool({ name: "run_code", arguments: { code } });
    // The member handler throws (file not authorized for this session); the
    // sandbox surfaces it as an error result, not the row count.
    expect((result as CallToolText).isError ?? false).toBe(true);
    expect(textPayload(result).toLowerCase()).toMatch(/not found|no .*file|unauthor|forbidden/);
    await intruder.close();
  });
});

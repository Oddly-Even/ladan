/**
 * file-workbench template — Phase 1 end-to-end:
 *
 *   1. Create provider credential + embedding model.
 *   2. Create an `mcp_server` row with `template_id = "file-workbench"`.
 *   3. Connect an in-memory MCP client; confirm `upload_file` exists and its
 *      output text includes the REST URL, the session header, and the bearer.
 *   4. POST a text/plain fixture through `performMcpUpload`; process the
 *      ingest synchronously via `processFileIngest` (deterministic embedder)
 *      since we don't want a BullMQ worker in-process for tests.
 *   5. Assert the row flipped to `ready`, chunks exist with `uploaded_file_id`
 *      set, and the per-dim embedding table has rows.
 *
 * Phases 2-4 will add qa, summarize, list_files, delete_file, cleanup tests
 * in this same file.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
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
import { cleanupExpiredMcpFiles } from "@/lib/files/mcp-cleanup";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the bundled file-workbench template.
import "@/mcp-templates";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { deterministicChatModel } from "../helpers/deterministic-chat";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, collection, embedding_model, completion_model, provider_credential, crawl_source, crawl_run, page, chunk, uploaded_file RESTART IDENTITY CASCADE`,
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
  // Set BEFORE connect — the SDK reads `transport.sessionId` to populate
  // `extra.sessionId` for tool callbacks. Tests that pass `undefined`
  // simulate a stateless client (no MCP session established).
  if (sessionId) serverTransport.sessionId = sessionId;
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return { client };
}

async function startTextFileServer(
  text: string,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    if (req.url === "/file.txt") {
      const body = Buffer.from(text, "utf8");
      res.writeHead(200, {
        "Content-Type": "text/plain",
        "Content-Length": String(body.length),
      });
      res.end(body);
      return;
    }
    res.writeHead(404).end();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    url: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve, reject) => server.close((err) => (err ? reject(err) : resolve()))),
  };
}

type CallToolText = { content: Array<{ type: string; text?: string }> };

function textPayload(result: unknown): string {
  const r = result as CallToolText;
  if (!Array.isArray(r.content) || r.content.length !== 1) {
    throw new Error(`unexpected content shape: ${JSON.stringify(r.content)}`);
  }
  const first = r.content[0]!;
  if (first.type !== "text" || typeof first.text !== "string") {
    throw new Error(`expected single text content, got ${first.type}`);
  }
  return first.text;
}

describe("file-workbench Phase 1", () => {
  it("registers all five file-workbench tools", async () => {
    const { server } = await setupServer("workbench-1");
    const sessionId = "session-abc-123";
    const { client } = await connectedClient(server.id, server.slug, sessionId);

    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name).sort()).toEqual([
      "delete_file",
      "ingest_url",
      "list_files",
      "qa",
      "summarize",
    ]);
  });

  it("ingest_url: fetches the URL, drives ingestion to ready, returns status=ready", async () => {
    const fixture = await startTextFileServer("From URL fixture: planets.\n");
    try {
      const { server } = await setupServer("workbench-url");
      const sessionId = "session-url";
      // The real wait blocks on a BullMQ worker we don't run in tests; inject
      // a wait that drives `processFileIngest` synchronously and then reads
      // the row back. The tool then sees the row as `ready` and the test
      // verifies the chunks landed.
      const { client } = await connectedClient(server.id, server.slug, sessionId, {
        ingestUrlDeps: {
          waitForFileReady: async (fileId) => {
            await processFileIngest(fileId, {
              embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
            });
            const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, fileId));
            if (!row) throw new Error(`file ${fileId} vanished mid-test`);
            return row;
          },
        },
      });
      const result = await client.callTool({
        name: "ingest_url",
        arguments: { url: `${fixture.url}/file.txt`, filename: "planets.txt" },
      });
      const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
      expect(errored.isError).toBeFalsy();
      const payload = JSON.parse(errored.content[0]!.text ?? "{}") as {
        file_id: string;
        status: string;
      };
      expect(payload.file_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(payload.status).toBe("ready");
      const chunks = await db.select().from(chunk).where(eq(chunk.uploadedFileId, payload.file_id));
      expect(chunks.length).toBeGreaterThan(0);
    } finally {
      await fixture.close();
    }
  });

  it("ingest_url: surfaces a timeout error if ingestion does not complete in time", async () => {
    const fixture = await startTextFileServer("Timeout fixture\n");
    try {
      const { server } = await setupServer("workbench-url-timeout");
      const sessionId = "session-url-timeout";
      // Short-circuit the wait deps to a tight timeout — file stays `queued`
      // because nothing in this test drives ingestion. The tool must surface
      // a clean isError=true with status='queued' and a retry-able message.
      const { client } = await connectedClient(server.id, server.slug, sessionId, {
        ingestUrlDeps: { waitTimeoutMs: 50 },
      });
      const result = await client.callTool({
        name: "ingest_url",
        arguments: { url: `${fixture.url}/file.txt` },
      });
      const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
      expect(errored.isError).toBe(true);
      const payload = JSON.parse(errored.content[0]?.text ?? "{}") as {
        error: string;
        status: string;
        file_id: string;
      };
      expect(payload.status).toBe("queued");
      expect(payload.file_id).toMatch(/^[0-9a-f-]{36}$/);
      expect(payload.error).toMatch(/retry ingest_url|list_files/);
    } finally {
      await fixture.close();
    }
  });

  it("ingest_url: refuses when the session header is missing", async () => {
    const fixture = await startTextFileServer("anything");
    try {
      const { server } = await setupServer("workbench-url-no-session");
      const { client } = await connectedClient(server.id, server.slug, undefined);
      const result = await client.callTool({
        name: "ingest_url",
        arguments: { url: `${fixture.url}/file.txt` },
      });
      const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
      expect(errored.isError).toBe(true);
      expect(errored.content[0]?.text ?? "").toMatch(/Mcp-Session-Id/);
    } finally {
      await fixture.close();
    }
  });

  it("performs a REST upload and the worker indexes it end-to-end", async () => {
    const { server, model, cred } = await setupServer("workbench-3");
    const sessionId = "session-end-to-end";

    // Synthesize a small text/plain File. Three short lines so the
    // token-aware chunker produces at least one chunk.
    const text = "The quick brown fox jumps over the lazy dog.\nFile workbench test fixture.\n";
    const file = new File([text], "fixture.txt", { type: "text/plain" });

    const result = await performMcpUpload(server.slug, sessionId, file);
    expect(result.status).toBe("queued");
    expect(result.name).toBe("fixture.txt");
    // The File constructor appends `;charset=utf-8` to text/plain — the
    // extractor strips the parameter, but the row preserves the full mime.
    expect(result.mime_type).toMatch(/^text\/plain/);
    expect(result.file_id).toMatch(/^[0-9a-f-]{36}$/);
    // Session-scoped upload → expires_at is set and in the future.
    expect(result.expires_at).not.toBeNull();
    expect(new Date(result.expires_at!).getTime()).toBeGreaterThan(Date.now());

    // Run the ingest synchronously with a deterministic embedder.
    await processFileIngest(result.file_id, {
      embeddingModelFactory: async (credId, modelName) => {
        expect(credId).toBe(cred.id);
        expect(modelName).toBe("fake-embed-1536");
        return deterministicEmbedder(DIM, "provider");
      },
    });

    // Row flipped to ready, chunks landed, MCP scoping fields preserved.
    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, result.file_id));
    expect(row?.status).toBe("ready");
    expect(row?.mcpServerId).toBe(server.id);
    expect(row?.mcpSessionId).toBe(sessionId);
    expect(row?.collectionId).toBeNull();
    expect(row?.expiresAt).toBeInstanceOf(Date);

    const chunks = await db.select().from(chunk).where(eq(chunk.uploadedFileId, result.file_id));
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((c) => c.pageId === null && c.uploadedFileId === result.file_id)).toBe(
      true,
    );

    // The chunk_embedding_{dim} table got populated.
    const embRows = await db.execute(
      sql`SELECT chunk_id FROM ${sql.raw(`chunk_embedding_${model.dim}`)} WHERE embedding_model_id = ${model.id}`,
    );
    expect(embRows.length).toBe(chunks.length);
  });

  it("host-scoped upload: no session header → no expiry, accessible from any session", async () => {
    const { server } = await setupServer("workbench-host");
    const file = new File(["Host-scoped fixture content."], "host.txt", { type: "text/plain" });

    // Upload WITHOUT a session id → host-scoped.
    const result = await performMcpUpload(server.slug, undefined, file);
    expect(result.expires_at).toBeNull();
    expect(result.url).toBe(`http://localhost:3001/api/files/${result.file_id}`);

    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, result.file_id));
    expect(row?.mcpServerId).toBe(server.id);
    expect(row?.mcpSessionId).toBeNull();
    expect(row?.expiresAt).toBeNull();

    // Index, then verify two different sessions can both see + qa it.
    await processFileIngest(result.file_id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    for (const sessionId of ["session-A", "session-B"]) {
      const { client } = await connectedClient(server.id, server.slug, sessionId, {
        searchDeps: {
          embedQuery: async (_c, q) => {
            const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
            return out.embeddings[0]!;
          },
        },
        qaGraphDeps: {
          buildChatModel: () => deterministicChatModel({ responsePrefix: "HOST-QA:" }),
        },
      });
      const qaRes = await client.callTool({
        name: "qa",
        arguments: { question: "What does the file say?", file_ids: [result.file_id] },
      });
      const errored = qaRes as { isError?: boolean; content: Array<{ text?: string }> };
      expect(errored.isError).toBeFalsy();
      const payload = JSON.parse(errored.content[0]!.text ?? "{}") as { answer: string };
      expect(payload.answer).toContain("HOST-QA:");
    }
  });

  it("ingest_url: short-circuits on self-URLs (no duplicate file row)", async () => {
    const { server } = await setupServer("workbench-self-url");
    const sessionId = "session-self";

    // Upload session-scoped via REST.
    const file = new File(["Self-URL fixture."], "self.txt", { type: "text/plain" });
    const upload = await performMcpUpload(server.slug, sessionId, file);
    await processFileIngest(upload.file_id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    // Call ingest_url with the URL the upload returned — should resolve to the
    // same file_id without creating a duplicate.
    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const beforeCount = await db.select().from(uploadedFile);
    const result = await client.callTool({
      name: "ingest_url",
      arguments: { url: upload.url },
    });
    const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
    expect(errored.isError).toBeFalsy();
    const payload = JSON.parse(errored.content[0]!.text ?? "{}") as {
      file_id: string;
      status: string;
    };
    expect(payload.file_id).toBe(upload.file_id);
    expect(payload.status).toBe("ready");

    const afterCount = await db.select().from(uploadedFile);
    expect(afterCount.length).toBe(beforeCount.length);
  });

  it("qa: returns a grounded answer with citations against an uploaded file", async () => {
    const { server } = await setupServer("workbench-qa");
    const sessionId = "session-qa";

    // Upload + ingest a small text file.
    const text =
      "The capital of France is Paris.\nWater boils at 100 degrees Celsius at sea level.";
    const file = new File([text], "facts.txt", { type: "text/plain" });
    const upload = await performMcpUpload(server.slug, sessionId, file);
    await processFileIngest(upload.file_id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    // Connect MCP client with deterministic embedder for the query and a
    // deterministic chat fake for synthesize. Embedder must match the
    // ingest one so the query vector lives in the same space.
    const { client } = await connectedClient(server.id, server.slug, sessionId, {
      searchDeps: {
        embedQuery: async (_collectionId, q) => {
          const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
          const first = out.embeddings[0];
          if (!first) throw new Error("no embedding");
          return first;
        },
      },
      qaGraphDeps: {
        buildChatModel: () => deterministicChatModel({ responsePrefix: "FW-QA:" }),
      },
    });

    const result = await client.callTool({
      name: "qa",
      arguments: { question: "What is the capital of France?", file_ids: [upload.file_id] },
    });
    const payload = textPayload(result);
    const parsed = JSON.parse(payload) as { answer: string; citations: Array<{ n: number }> };
    expect(parsed.answer).toContain("FW-QA:");
    expect(parsed.answer).toContain("[1]");
    expect(parsed.citations.length).toBeGreaterThan(0);
    expect(parsed.citations[0]!.n).toBe(1);
  });

  it("qa: rejects a file_id from a different session (cross-session isolation)", async () => {
    const { server } = await setupServer("workbench-iso");
    const sessionA = "session-A";
    const sessionB = "session-B";

    const text = "Confidential data for session A.";
    const file = new File([text], "secret.txt", { type: "text/plain" });
    const upload = await performMcpUpload(server.slug, sessionA, file);
    await processFileIngest(upload.file_id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    // Connect as session B and try to access session A's file id.
    const { client } = await connectedClient(server.id, server.slug, sessionB, {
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
      arguments: { question: "what does the file say?", file_ids: [upload.file_id] },
    });
    // Error surface: result.isError is true and the text describes the denial.
    const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
    expect(errored.isError).toBe(true);
    expect(errored.content[0]?.text ?? "").toMatch(/forbidden|expired|not-yet-ready/);
  });

  it("qa: refuses when the session header is missing", async () => {
    const { server } = await setupServer("workbench-no-session");
    const text = "anything";
    const file = new File([text], "x.txt", { type: "text/plain" });
    const upload = await performMcpUpload(server.slug, "any-session", file);
    await processFileIngest(upload.file_id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    const { client } = await connectedClient(server.id, server.slug, undefined, {
      qaGraphDeps: { buildChatModel: () => deterministicChatModel() },
    });

    const result = await client.callTool({
      name: "qa",
      arguments: { question: "anything", file_ids: [upload.file_id] },
    });
    const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
    expect(errored.isError).toBe(true);
    expect(errored.content[0]?.text ?? "").toMatch(/Mcp-Session-Id/);
  });

  it("summarize: returns a non-empty summary against an uploaded file (map-reduce)", async () => {
    const { server } = await setupServer("workbench-sum");
    const sessionId = "session-sum";

    // A few sentences — even at default chunkSize this will produce one
    // chunk; the graph still runs both map and reduce steps deterministically.
    const text =
      "Mercury is the smallest planet in the Solar System. " +
      "Venus has a thick atmosphere of carbon dioxide. " +
      "Earth is the only known planet with abundant liquid water. " +
      "Mars has the largest volcano in the Solar System.";
    const file = new File([text], "planets.txt", { type: "text/plain" });
    const upload = await performMcpUpload(server.slug, sessionId, file);
    await processFileIngest(upload.file_id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    // The map call sees the per-chunk prompt; the reduce call sees the
    // joined chunk summaries. Different response prefixes let us assert
    // both phases ran.
    let callIndex = 0;
    const chatModel = deterministicChatModel({
      build: (prompt) => {
        callIndex += 1;
        // The reduce-stage prompt contains "[Chunk 1]" markers.
        const promptText = JSON.stringify(prompt);
        const phase = promptText.includes("[Chunk 1]") ? "REDUCE" : "MAP";
        return `SUM-${phase}-${callIndex}: deterministic summary chunk`;
      },
    });

    const { client } = await connectedClient(server.id, server.slug, sessionId, {
      summarizeGraphDeps: { buildChatModel: () => chatModel },
    });

    const result = await client.callTool({
      name: "summarize",
      arguments: { file_id: upload.file_id, style: "bullets" },
    });
    const payload = textPayload(result);
    const parsed = JSON.parse(payload) as { summary: string; chunkCount: number };
    expect(parsed.chunkCount).toBeGreaterThan(0);
    expect(parsed.summary).toContain("SUM-REDUCE-");
    // The reduce call happened at least once; the map calls preceded it.
    expect(callIndex).toBeGreaterThanOrEqual(parsed.chunkCount + 1);
  });

  it("summarize: rejects a file_id from a different session", async () => {
    const { server } = await setupServer("workbench-sum-iso");
    const sessionA = "session-A";
    const sessionB = "session-B";

    const file = new File(["confidential"], "x.txt", { type: "text/plain" });
    const upload = await performMcpUpload(server.slug, sessionA, file);
    await processFileIngest(upload.file_id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    const { client } = await connectedClient(server.id, server.slug, sessionB, {
      summarizeGraphDeps: { buildChatModel: () => deterministicChatModel() },
    });

    const result = await client.callTool({
      name: "summarize",
      arguments: { file_id: upload.file_id, style: "executive" },
    });
    const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
    expect(errored.isError).toBe(true);
    expect(errored.content[0]?.text ?? "").toMatch(/forbidden|expired|not-yet-ready/);
  });

  it("list_files: returns only the calling session's files", async () => {
    const { server } = await setupServer("workbench-list");
    const sessionA = "session-A";
    const sessionB = "session-B";

    const fileA = new File(["alpha"], "a.txt", { type: "text/plain" });
    const fileB = new File(["beta"], "b.txt", { type: "text/plain" });
    const uploadA = await performMcpUpload(server.slug, sessionA, fileA);
    const uploadB = await performMcpUpload(server.slug, sessionB, fileB);

    const { client: clientA } = await connectedClient(server.id, server.slug, sessionA);
    const resultA = await clientA.callTool({ name: "list_files", arguments: {} });
    const payloadA = textPayload(resultA);
    const parsedA = JSON.parse(payloadA) as { files: Array<{ file_id: string; name: string }> };
    expect(parsedA.files).toHaveLength(1);
    expect(parsedA.files[0]!.file_id).toBe(uploadA.file_id);
    expect(parsedA.files[0]!.name).toBe("a.txt");

    const { client: clientB } = await connectedClient(server.id, server.slug, sessionB);
    const resultB = await clientB.callTool({ name: "list_files", arguments: {} });
    const parsedB = JSON.parse(textPayload(resultB)) as { files: Array<{ file_id: string }> };
    expect(parsedB.files).toHaveLength(1);
    expect(parsedB.files[0]!.file_id).toBe(uploadB.file_id);
  });

  it("list_files: refuses without an Mcp-Session-Id header", async () => {
    const { server } = await setupServer("workbench-list-no-session");
    const { client } = await connectedClient(server.id, server.slug, undefined);
    const result = await client.callTool({ name: "list_files", arguments: {} });
    const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
    expect(errored.isError).toBe(true);
    expect(errored.content[0]?.text ?? "").toMatch(/Mcp-Session-Id/);
  });

  it("delete_file: removes the file row + chunks for the calling session", async () => {
    const { server } = await setupServer("workbench-del");
    const sessionId = "session-del";
    const file = new File(["delete me"], "del.txt", { type: "text/plain" });
    const upload = await performMcpUpload(server.slug, sessionId, file);
    await processFileIngest(upload.file_id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    // Sanity: chunks exist before delete.
    const chunksBefore = await db
      .select()
      .from(chunk)
      .where(eq(chunk.uploadedFileId, upload.file_id));
    expect(chunksBefore.length).toBeGreaterThan(0);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "delete_file",
      arguments: { file_id: upload.file_id },
    });
    const parsed = JSON.parse(textPayload(result)) as { deleted: boolean };
    expect(parsed.deleted).toBe(true);

    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, upload.file_id));
    expect(row).toBeUndefined();
    const chunksAfter = await db
      .select()
      .from(chunk)
      .where(eq(chunk.uploadedFileId, upload.file_id));
    expect(chunksAfter.length).toBe(0);
  });

  it("delete_file: cross-session attempt returns deleted=false and leaves the row intact", async () => {
    const { server } = await setupServer("workbench-del-iso");
    const sessionA = "session-A";
    const sessionB = "session-B";
    const file = new File(["dont delete me"], "x.txt", { type: "text/plain" });
    const upload = await performMcpUpload(server.slug, sessionA, file);

    const { client } = await connectedClient(server.id, server.slug, sessionB);
    const result = await client.callTool({
      name: "delete_file",
      arguments: { file_id: upload.file_id },
    });
    const parsed = JSON.parse(textPayload(result)) as { deleted: boolean };
    expect(parsed.deleted).toBe(false);

    // Row still there.
    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, upload.file_id));
    expect(row?.id).toBe(upload.file_id);
  });

  it("cleanup job: purges expired rows + cascades chunks", async () => {
    const { server } = await setupServer("workbench-cleanup");
    const sessionId = "session-cleanup";
    const file = new File(["stale content"], "stale.txt", { type: "text/plain" });
    const upload = await performMcpUpload(server.slug, sessionId, file);
    await processFileIngest(upload.file_id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    // Force expiry into the past, then run the cleanup pass.
    await db
      .update(uploadedFile)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(uploadedFile.id, upload.file_id));

    const result = await cleanupExpiredMcpFiles({ now: new Date() });
    expect(result.purged).toBeGreaterThanOrEqual(1);

    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, upload.file_id));
    expect(row).toBeUndefined();
    const chunks = await db.select().from(chunk).where(eq(chunk.uploadedFileId, upload.file_id));
    expect(chunks.length).toBe(0);
  });

  it("rejects an upload to a server bound to a different template", async () => {
    const cred = await createProviderCredential({
      kind: "openai",
      label: "wrong-template-cred",
      apiKey: "sk-test-XXXX",
    });
    await createEmbeddingModel({
      name: "wrong-template-model",
      providerCredentialId: cred.id,
      modelName: "fake-embed-1536",
      dim: DIM,
    });
    // A `knowledge`-template server should reject file-workbench REST uploads.
    const wrongServer = await createMcpServerFromTemplate({
      slug: "not-a-workbench",
      name: "Not a workbench",
      templateId: "knowledge",
      parameterValues: { collections: [] },
    });

    const file = new File(["x"], "x.txt", { type: "text/plain" });
    await expect(performMcpUpload(wrongServer.slug, "any-session", file)).rejects.toMatchObject({
      status: 409,
    });
  });
});

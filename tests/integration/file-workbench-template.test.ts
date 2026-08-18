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
import { chunk, stagedFile, uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { resolveDeploymentRuntimeModels } from "@/lib/runtime/policy";
import { runtimeToolResolver } from "@/lib/runtime/surface";
import { seedWorkbenchChannel } from "../helpers/seed-collection";
import { performMcpUpload } from "@/lib/files/mcp-upload";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { cleanupExpiredMcpFiles } from "@/lib/files/mcp-cleanup";
import { cleanupExpiredStagedFiles } from "@/lib/files/staged-cleanup";
import { performStagedUpload } from "@/lib/files/staged-files";
import { s3Storage } from "@/lib/files/storage";
import { createApiKey } from "@/lib/auth/api-keys";
import { GET as STAGED_GET } from "@/app/api/uploads/[id]/route";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the bundled file-workbench template.
import "@/mcp-templates";

import { buildFileRef, parseFileRef } from "@/lib/mcp/tools/session-files/file-ref";
import { mintTestWorkspace } from "../helpers/workspace";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { deterministicChatModel } from "../helpers/deterministic-chat";

const DIM = 1536;
/** 1×1 PNG — exercises the image-rehost path without a real fixture file. */
const PNG_1PX_B64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

/** Build the composite '{name}#{uuid}' file_id used by qa/summarize/delete_file. */
function composite(uuid: string, name: string): string {
  return buildFileRef(uuid, name);
}

/** Extract the bare UUID from a composite file_id — for internal API + DB calls. */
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

/**
 * Mint a workspace bound to the transport session (origin-session
 * continuity), then upload into it — the file becomes visible to tools
 * called with that `Mcp-Session-Id`.
 */
async function uploadForSession(
  server: { id: string; slug: string },
  sessionId: string,
  file: File,
) {
  const workspaceId = await mintTestWorkspace({
    mcpServerId: server.id,
    originMcpSessionId: sessionId,
  });
  return performMcpUpload(server, workspaceId, file);
}

async function setupServer(slug: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  // First models on the deployment ⇒ the defaults the runtime surface's file
  // workbench materializes from.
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
  // A collection-less service channel — its id is the surface identity for
  // storage keys and `performMcpUpload`'s runtime branch.
  const { surface } = await seedWorkbenchChannel(slug);
  return { server: surface, model, cred, chatModelRow };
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
      // A (dummy) grant-scoped access — the capability filter only applies to
      // grant-scoped surfaces, mirroring the wire.
      apiKeyId: "11111111-1111-1111-1111-111111111111",
      identity: null,
      keyCeiling: { collectionIds: [], capabilities: ["file_workbench"] },
    },
    resolveTools: runtimeToolResolver(models),
    exposureSettings: { modes: ["flat"], pinned: [] },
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
  it("registers all eight file-workbench tools", async () => {
    const { server } = await setupServer("workbench-1");
    const sessionId = "session-abc-123";
    const { client } = await connectedClient(server.id, server.slug, sessionId);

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

  it("ingest_urls: fetches a URL, drives ingestion to ready, returns status=ready", async () => {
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
      const url = `${fixture.url}/file.txt`;
      const result = await client.callTool({
        name: "ingest_urls",
        arguments: { urls: [url] },
      });
      const errored = result as {
        isError?: boolean;
        content: Array<{
          type: string;
          text?: string;
          uri?: string;
          name?: string;
          mimeType?: string;
        }>;
      };
      expect(errored.isError).toBeFalsy();
      const payload = JSON.parse(errored.content[0]!.text ?? "{}") as {
        files: Array<{ file_id: string; status: string }>;
      };
      expect(payload.files).toHaveLength(1);
      // Composite shape '{name}#{uuid}'.
      expect(payload.files[0]!.file_id).toMatch(/^file\.txt#[0-9a-f-]{36}$/);
      expect(payload.files[0]!.status).toBe("ready");
      // A typed resource_link is emitted alongside the JSON, pointing at the
      // reusable source URL — the cross-server file handle.
      const links = errored.content.filter((c) => c.type === "resource_link");
      expect(links).toHaveLength(1);
      expect(links[0]!.uri).toBe(url);
      expect(links[0]!.name).toBe("file.txt");
      const chunks = await db
        .select()
        .from(chunk)
        .where(eq(chunk.uploadedFileId, uuidOf(payload.files[0]!.file_id)));
      expect(chunks.length).toBeGreaterThan(0);
    } finally {
      await fixture.close();
    }
  });

  it("ingest_urls: batches multiple URLs in parallel; preserves order; partial-failure surfaces per-URL", async () => {
    const goodA = await startTextFileServer("Good A content.\n");
    const goodB = await startTextFileServer("Good B content.\n");
    try {
      const { server } = await setupServer("workbench-url-batch");
      const sessionId = "session-url-batch";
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
      // Three URLs: two valid, one pointing at a closed port → fetch error.
      // The whole batch must NOT fail; the bad URL surfaces as a per-URL error
      // entry while the others land as `ready`.
      const result = await client.callTool({
        name: "ingest_urls",
        arguments: {
          urls: [
            `${goodA.url}/file.txt`,
            "http://127.0.0.1:1/should-fail.txt",
            `${goodB.url}/file.txt`,
          ],
        },
      });
      const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
      expect(errored.isError).toBeFalsy(); // not ALL failed
      const payload = JSON.parse(errored.content[0]!.text ?? "{}") as {
        files: Array<{ file_id?: string; status?: string; error?: string; url: string }>;
      };
      expect(payload.files).toHaveLength(3);
      // Order preserved: A, bad, B — successful entries return composite file_ids.
      expect(payload.files[0]!.status).toBe("ready");
      expect(payload.files[0]!.file_id).toMatch(/^file\.txt#[0-9a-f-]{36}$/);
      expect(payload.files[1]!.error).toBeTruthy();
      expect(payload.files[1]!.url).toBe("http://127.0.0.1:1/should-fail.txt");
      expect(payload.files[2]!.status).toBe("ready");
      expect(payload.files[2]!.file_id).toMatch(/^file\.txt#[0-9a-f-]{36}$/);
    } finally {
      await goodA.close();
      await goodB.close();
    }
  });

  it("ingest_urls: surfaces a timeout error per-URL if ingestion does not complete in time", async () => {
    const fixture = await startTextFileServer("Timeout fixture\n");
    try {
      const { server } = await setupServer("workbench-url-timeout");
      const sessionId = "session-url-timeout";
      // Short-circuit the wait deps to a tight timeout — file stays `queued`
      // because nothing in this test drives ingestion. The tool must surface
      // the per-URL timeout in the files array AND, since this is the only
      // URL and it failed, set isError=true.
      const { client } = await connectedClient(server.id, server.slug, sessionId, {
        ingestUrlDeps: { waitTimeoutMs: 50 },
      });
      const result = await client.callTool({
        name: "ingest_urls",
        arguments: { urls: [`${fixture.url}/file.txt`] },
      });
      const errored = result as {
        isError?: boolean;
        content: Array<{ type: string; text?: string }>;
      };
      expect(errored.isError).toBe(true);
      const payload = JSON.parse(errored.content[0]?.text ?? "{}") as {
        files: Array<{ error: string; status: string; file_id: string }>;
      };
      expect(payload.files).toHaveLength(1);
      expect(payload.files[0]!.status).toBe("queued");
      // No successful ingest → no resource_link emitted.
      expect(errored.content.some((c) => c.type === "resource_link")).toBe(false);
      // Timeout path still surfaces the composite — looked up via loadUploadedFileName.
      expect(payload.files[0]!.file_id).toMatch(/^file\.txt#[0-9a-f-]{36}$/);
      expect(payload.files[0]!.error).toMatch(/ingest_urls|list_files/);
    } finally {
      await fixture.close();
    }
  });

  it("ingest_urls: mints a fresh workspace when no session is present", async () => {
    const fixture = await startTextFileServer("no-session mint fixture\n");
    try {
      const { server } = await setupServer("workbench-url-no-session");
      const { client } = await connectedClient(server.id, server.slug, undefined, {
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
        name: "ingest_urls",
        arguments: { urls: [`${fixture.url}/file.txt`] },
      });
      const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
      expect(errored.isError).toBeFalsy();
      const payload = JSON.parse(errored.content[0]!.text ?? "{}") as {
        files: Array<{ file_id: string; status: string }>;
        workspace_id?: string;
      };
      expect(payload.files).toHaveLength(1);
      expect(payload.files[0]!.status).toBe("ready");
      // No session, no explicit handle — the state-creating tool minted one.
      expect(payload.workspace_id).toMatch(/^ws_[0-9a-f-]{36}$/);
      const [row] = await db
        .select()
        .from(uploadedFile)
        .where(eq(uploadedFile.id, uuidOf(payload.files[0]!.file_id)));
      expect(row?.workspaceId).toBe(payload.workspace_id);
    } finally {
      await fixture.close();
    }
  });

  it("performs a REST upload and the worker indexes it end-to-end", async () => {
    const { server, model, cred } = await setupServer("workbench-3");
    const workspaceId = await mintTestWorkspace({
      mcpServerId: server.id,
      originMcpSessionId: "session-end-to-end",
    });

    // Synthesize a small text/plain File. Three short lines so the
    // token-aware chunker produces at least one chunk.
    const text = "The quick brown fox jumps over the lazy dog.\nFile workbench test fixture.\n";
    const file = new File([text], "fixture.txt", { type: "text/plain" });

    const result = await performMcpUpload(server, workspaceId, file);
    expect(result.status).toBe("queued");
    expect(result.name).toBe("fixture.txt");
    // The File constructor appends `;charset=utf-8` to text/plain — the
    // extractor strips the parameter, but the row preserves the full mime.
    expect(result.mime_type).toMatch(/^text\/plain/);
    // Composite shape: '{name}#{uuid}'.
    expect(result.file_id).toMatch(/^fixture\.txt#[0-9a-f-]{36}$/);
    // Session-scoped upload → expires_at is set and in the future.
    expect(result.expires_at).not.toBeNull();
    expect(new Date(result.expires_at!).getTime()).toBeGreaterThan(Date.now());

    const uuid = uuidOf(result.file_id);

    // Run the ingest synchronously with a deterministic embedder.
    await processFileIngest(uuid, {
      embeddingModelFactory: async (credId, modelName) => {
        expect(credId).toBe(cred.id);
        expect(modelName).toBe("fake-embed-1536");
        return deterministicEmbedder(DIM, "provider");
      },
    });

    // Row flipped to ready, chunks landed, MCP scoping fields preserved.
    const [row] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, uuid));
    expect(row?.status).toBe("ready");
    expect(row?.mcpServerId).toBe(server.id);
    expect(row?.workspaceId).toBe(workspaceId);
    expect(row?.collectionId).toBeNull();
    expect(row?.expiresAt).toBeInstanceOf(Date);

    const chunks = await db.select().from(chunk).where(eq(chunk.uploadedFileId, uuid));
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((c) => c.sourceDocumentId === null && c.uploadedFileId === uuid)).toBe(
      true,
    );

    // Vectors land in the Tier-1 content-addressed cache (one row per distinct
    // chunk text). Session files have no collection, so there is no Tier-2
    // derived table; QA over them reads the cache directly.
    const cacheRows = await db.execute(
      sql`SELECT content_hash FROM embedding_cache WHERE model_key = ${model.seq}`,
    );
    expect(cacheRows.length).toBe(chunks.length);
  });

  // Host-scoped uploads + the /api/files self-URL short-circuit are both
  // retired in favor of the staging tier — see the staged-file tests below.

  it("qa: returns a grounded answer with citations against an uploaded file", async () => {
    const { server } = await setupServer("workbench-qa");
    const sessionId = "session-qa";

    // Upload + ingest a small text file.
    const text =
      "The capital of France is Paris.\nWater boils at 100 degrees Celsius at sea level.";
    const file = new File([text], "facts.txt", { type: "text/plain" });
    const upload = await uploadForSession(server, sessionId, file);
    await processFileIngest(uuidOf(upload.file_id), {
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

    const result = (await client.callTool({
      name: "qa",
      arguments: { question: "What is the capital of France?", file_ids: [upload.file_id] },
    })) as { content: Array<{ type: string; text?: string }>; structuredContent?: unknown };
    // The answer Markdown is the text content block (rendered generically by a host);
    const answer = textPayload(result);
    expect(answer).toContain("FW-QA:");
    expect(answer).toContain("[1]");
    // …structured data (citations) rides in structuredContent.
    const sc = result.structuredContent as { citations: Array<{ n: number }> };
    expect(sc.citations.length).toBeGreaterThan(0);
    expect(sc.citations[0]!.n).toBe(1);
  });

  it("qa: attaches a cited document's figure as a resource_link image block", async () => {
    const { server } = await setupServer("workbench-qa-img");
    const sessionId = "session-qa-img";

    // Markdown with an embedded image → rehosted to /api/assets at ingest.
    const md = `# Reset guide\n\nPress the button shown below.\n\n![the reset button](data:image/png;base64,${PNG_1PX_B64})`;
    const file = new File([md], "guide.md", { type: "text/markdown" });
    const upload = await uploadForSession(server, sessionId, file);
    await processFileIngest(uuidOf(upload.file_id), {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    const { client } = await connectedClient(server.id, server.slug, sessionId, {
      searchDeps: {
        embedQuery: async (_c, q) => {
          const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
          return out.embeddings[0]!;
        },
      },
      qaGraphDeps: {
        buildChatModel: () => deterministicChatModel({ responsePrefix: "FW-QA:" }),
      },
    });

    const result = (await client.callTool({
      name: "qa",
      arguments: { question: "how do I reset?", file_ids: [upload.file_id] },
    })) as {
      content: Array<{
        type: string;
        text?: string;
        uri?: string;
        mimeType?: string;
        annotations?: { audience?: string[] };
      }>;
    };

    // Prose is a text block; the figure follows as a typed image resource_link.
    const text = result.content.find((b) => b.type === "text");
    expect(text?.text).toContain("FW-QA:");
    const link = result.content.find((b) => b.type === "resource_link");
    expect(link?.uri).toMatch(/\/api\/assets\/[0-9a-f-]+(\.\w+)?\?sig=/);
    expect(link?.mimeType).toBe("image/png");
    expect(link?.annotations?.audience).toEqual(["user"]);
  });

  it("qa: rejects a file_id from a different session (cross-session isolation)", async () => {
    const { server } = await setupServer("workbench-iso");
    const sessionA = "session-A";
    const sessionB = "session-B";

    const text = "Confidential data for session A.";
    const file = new File([text], "secret.txt", { type: "text/plain" });
    const upload = await uploadForSession(server, sessionA, file);
    await processFileIngest(uuidOf(upload.file_id), {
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

  it("qa: without a session, a workspace-scoped file_id is invisible (forbidden)", async () => {
    const { server } = await setupServer("workbench-no-session");
    const text = "anything";
    const file = new File([text], "x.txt", { type: "text/plain" });
    const upload = await uploadForSession(server, "any-session", file);
    await processFileIngest(uuidOf(upload.file_id), {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    // No transport session, no workspace_id argument ⇒ no workspace resolves;
    // only host-scoped files are visible, so the workspace file reads as
    // forbidden/unknown — not a "session required" transport error.
    const { client } = await connectedClient(server.id, server.slug, undefined, {
      qaGraphDeps: { buildChatModel: () => deterministicChatModel() },
    });

    const result = await client.callTool({
      name: "qa",
      arguments: { question: "anything", file_ids: [upload.file_id] },
    });
    const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
    expect(errored.isError).toBe(true);
    expect(errored.content[0]?.text ?? "").toMatch(/forbidden, expired, or unknown file/);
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
    const upload = await uploadForSession(server, sessionId, file);
    await processFileIngest(uuidOf(upload.file_id), {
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

    const result = (await client.callTool({
      name: "summarize",
      arguments: { file_id: upload.file_id, style: "bullets" },
    })) as { content: Array<{ type: string; text?: string }>; structuredContent?: unknown };
    // The summary Markdown is the text content block;
    const summary = textPayload(result);
    expect(summary).toContain("SUM-REDUCE-");
    // …structured data (chunkCount) rides in structuredContent.
    const sc = result.structuredContent as { chunkCount: number };
    expect(sc.chunkCount).toBeGreaterThan(0);
    // The reduce call happened at least once; the map calls preceded it.
    expect(callIndex).toBeGreaterThanOrEqual(sc.chunkCount + 1);
  });

  it("summarize: attaches the document's figure as a resource_link image block", async () => {
    const { server } = await setupServer("workbench-sum-img");
    const sessionId = "session-sum-img";

    const md = `# Reset guide\n\nPress the button shown below.\n\n![the reset button](data:image/png;base64,${PNG_1PX_B64})`;
    const file = new File([md], "guide.md", { type: "text/markdown" });
    const upload = await uploadForSession(server, sessionId, file);
    await processFileIngest(uuidOf(upload.file_id), {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    const { client } = await connectedClient(server.id, server.slug, sessionId, {
      summarizeGraphDeps: { buildChatModel: () => deterministicChatModel() },
    });

    const result = (await client.callTool({
      name: "summarize",
      arguments: { file_id: upload.file_id },
    })) as {
      content: Array<{
        type: string;
        text?: string;
        uri?: string;
        mimeType?: string;
        annotations?: { audience?: string[] };
      }>;
    };

    // Prose is a text block; the figure follows as a typed image resource_link.
    expect(result.content.find((b) => b.type === "text")?.text).toBeTruthy();
    const link = result.content.find((b) => b.type === "resource_link");
    expect(link?.uri).toMatch(/\/api\/assets\/[0-9a-f-]+(\.\w+)?\?sig=/);
    expect(link?.mimeType).toBe("image/png");
    expect(link?.annotations?.audience).toEqual(["user"]);
  });

  it("summarize: rejects a file_id from a different session", async () => {
    const { server } = await setupServer("workbench-sum-iso");
    const sessionA = "session-A";
    const sessionB = "session-B";

    const file = new File(["confidential"], "x.txt", { type: "text/plain" });
    const upload = await uploadForSession(server, sessionA, file);
    await processFileIngest(uuidOf(upload.file_id), {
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
    const uploadA = await uploadForSession(server, sessionA, fileA);
    const uploadB = await uploadForSession(server, sessionB, fileB);

    const { client: clientA } = await connectedClient(server.id, server.slug, sessionA);
    const resultA = (await clientA.callTool({ name: "list_files", arguments: {} })) as {
      structuredContent?: { files: Array<{ file_id: string; name: string }> };
    };
    const parsedA = resultA.structuredContent;
    if (!parsedA) throw new Error("expected structuredContent");
    expect(parsedA.files).toHaveLength(1);
    expect(parsedA.files[0]!.file_id).toBe(uploadA.file_id);
    expect(parsedA.files[0]!.name).toBe("a.txt");
    // The text channel is a readable listing carrying the same file_id.
    expect(textPayload(resultA)).toContain(`file_id: ${uploadA.file_id}`);

    const { client: clientB } = await connectedClient(server.id, server.slug, sessionB);
    const resultB = (await clientB.callTool({ name: "list_files", arguments: {} })) as {
      structuredContent?: { files: Array<{ file_id: string }> };
    };
    const parsedB = resultB.structuredContent;
    if (!parsedB) throw new Error("expected structuredContent");
    expect(parsedB.files).toHaveLength(1);
    expect(parsedB.files[0]!.file_id).toBe(uploadB.file_id);
  });

  it("list_files: without a session lists host-scoped files only (empty here)", async () => {
    const { server } = await setupServer("workbench-list-no-session");
    // A workspace-scoped file exists, but with no resolvable workspace it
    // must NOT be listed — and the call is a plain result, not an error.
    const hidden = new File(["hidden"], "hidden.txt", { type: "text/plain" });
    await uploadForSession(server, "session-elsewhere", hidden);

    const { client } = await connectedClient(server.id, server.slug, undefined);
    const result = (await client.callTool({ name: "list_files", arguments: {} })) as {
      isError?: boolean;
      structuredContent?: { files: unknown[]; workspace_id?: string };
    };
    expect(result.isError).toBeFalsy();
    expect(result.structuredContent?.files).toHaveLength(0);
    // No workspace resolved ⇒ no handle echoed.
    expect(result.structuredContent?.workspace_id).toBeUndefined();
  });

  it("delete_file: removes the file row + chunks for the calling session", async () => {
    const { server } = await setupServer("workbench-del");
    const sessionId = "session-del";
    const file = new File(["delete me"], "del.txt", { type: "text/plain" });
    const upload = await uploadForSession(server, sessionId, file);
    await processFileIngest(uuidOf(upload.file_id), {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    // Sanity: chunks exist before delete.
    const chunksBefore = await db
      .select()
      .from(chunk)
      .where(eq(chunk.uploadedFileId, uuidOf(upload.file_id)));
    expect(chunksBefore.length).toBeGreaterThan(0);

    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const result = await client.callTool({
      name: "delete_file",
      arguments: { file_id: upload.file_id },
    });
    const parsed = JSON.parse(textPayload(result)) as { deleted: boolean };
    expect(parsed.deleted).toBe(true);

    const [row] = await db
      .select()
      .from(uploadedFile)
      .where(eq(uploadedFile.id, uuidOf(upload.file_id)));
    expect(row).toBeUndefined();
    const chunksAfter = await db
      .select()
      .from(chunk)
      .where(eq(chunk.uploadedFileId, uuidOf(upload.file_id)));
    expect(chunksAfter.length).toBe(0);
  });

  it("delete_file: cross-session attempt returns deleted=false and leaves the row intact", async () => {
    const { server } = await setupServer("workbench-del-iso");
    const sessionA = "session-A";
    const sessionB = "session-B";
    const file = new File(["dont delete me"], "x.txt", { type: "text/plain" });
    const upload = await uploadForSession(server, sessionA, file);

    const { client } = await connectedClient(server.id, server.slug, sessionB);
    const result = await client.callTool({
      name: "delete_file",
      arguments: { file_id: upload.file_id },
    });
    const parsed = JSON.parse(textPayload(result)) as { deleted: boolean };
    expect(parsed.deleted).toBe(false);

    // Row still there.
    const [row] = await db
      .select()
      .from(uploadedFile)
      .where(eq(uploadedFile.id, uuidOf(upload.file_id)));
    expect(row?.id).toBe(uuidOf(upload.file_id));
  });

  it("cleanup job: purges expired rows + cascades chunks", async () => {
    const { server } = await setupServer("workbench-cleanup");
    const sessionId = "session-cleanup";
    const file = new File(["stale content"], "stale.txt", { type: "text/plain" });
    const upload = await uploadForSession(server, sessionId, file);
    await processFileIngest(uuidOf(upload.file_id), {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    // Force expiry into the past, then run the cleanup pass.
    await db
      .update(uploadedFile)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(uploadedFile.id, uuidOf(upload.file_id)));

    const result = await cleanupExpiredMcpFiles({ now: new Date() });
    expect(result.purged).toBeGreaterThanOrEqual(1);

    const [row] = await db
      .select()
      .from(uploadedFile)
      .where(eq(uploadedFile.id, uuidOf(upload.file_id)));
    expect(row).toBeUndefined();
    const chunks = await db
      .select()
      .from(chunk)
      .where(eq(chunk.uploadedFileId, uuidOf(upload.file_id)));
    expect(chunks.length).toBe(0);
  });

  // ---------------------------------------------------------------------
  // Composite file_id integrity (qa/summarize/delete_file accept the
  // '{name}#{uuid}' shape; bare UUIDs and name mismatches get rejected.)
  // ---------------------------------------------------------------------

  it("qa: rejects a bare UUID (composite required)", async () => {
    const { server } = await setupServer("workbench-bare-uuid");
    const sessionId = "session-bare-uuid";
    const file = new File(["bare-uuid fixture"], "bare.txt", { type: "text/plain" });
    const upload = await uploadForSession(server, sessionId, file);
    await processFileIngest(uuidOf(upload.file_id), {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });
    const { client } = await connectedClient(server.id, server.slug, sessionId, {
      qaGraphDeps: { buildChatModel: () => deterministicChatModel() },
    });
    // Pass the bare UUID (no `name#` prefix) — Zod refine on FileRefSchema
    // must reject this before the handler runs.
    const result = await client.callTool({
      name: "qa",
      arguments: { question: "anything", file_ids: [uuidOf(upload.file_id)] },
    });
    const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
    expect(errored.isError).toBe(true);
    expect(errored.content[0]?.text ?? "").toMatch(/composite|ingest_urls/);
  });

  it("qa: rejects a mismatched filename (NFC-equal check)", async () => {
    const { server } = await setupServer("workbench-name-mismatch");
    const sessionId = "session-name-mismatch";
    const file = new File(["truth"], "employees.docx", { type: "text/plain" });
    const upload = await uploadForSession(server, sessionId, file);
    await processFileIngest(uuidOf(upload.file_id), {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });
    const { client } = await connectedClient(server.id, server.slug, sessionId, {
      qaGraphDeps: { buildChatModel: () => deterministicChatModel() },
    });
    // Pass a composite with the right uuid but the wrong name.
    const tampered = composite(uuidOf(upload.file_id), "salaries.docx");
    const result = await client.callTool({
      name: "qa",
      arguments: { question: "anything", file_ids: [tampered] },
    });
    const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
    expect(errored.isError).toBe(true);
    expect(errored.content[0]?.text ?? "").toMatch(/name mismatch/);
  });

  it("delete_file: name mismatch returns deleted=false (no existence leak)", async () => {
    const { server } = await setupServer("workbench-del-mismatch");
    const sessionId = "session-del-mismatch";
    const file = new File(["leave me"], "truth.txt", { type: "text/plain" });
    const upload = await uploadForSession(server, sessionId, file);
    const { client } = await connectedClient(server.id, server.slug, sessionId);
    const tampered = composite(uuidOf(upload.file_id), "wrong.txt");
    const result = await client.callTool({
      name: "delete_file",
      arguments: { file_id: tampered },
    });
    const parsed = JSON.parse(textPayload(result)) as { deleted: boolean };
    // Silent miss — does NOT leak that the UUID actually exists under a
    // different name. Mirrors the cross-session probe-resistance surface.
    expect(parsed.deleted).toBe(false);
    // Row untouched.
    const [row] = await db
      .select()
      .from(uploadedFile)
      .where(eq(uploadedFile.id, uuidOf(upload.file_id)));
    expect(row?.id).toBe(uuidOf(upload.file_id));
  });

  it("qa: accepts NFD-form composite when stored name is NFC (Swedish filenames)", async () => {
    const { server } = await setupServer("workbench-nfc");
    const sessionId = "session-nfc";
    // The string "översikt.pdf" in NFC (precomposed) is what gets stored.
    const nfcName = "översikt.pdf".normalize("NFC");
    const file = new File(["overview"], nfcName, { type: "text/plain" });
    const upload = await uploadForSession(server, sessionId, file);
    await processFileIngest(uuidOf(upload.file_id), {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });
    // Build the composite with NFD (decomposed) and confirm it still accepts.
    const nfdName = nfcName.normalize("NFD");
    expect(nfdName).not.toBe(nfcName); // sanity: NFD differs from NFC for `ö`
    const ref = composite(uuidOf(upload.file_id), nfdName);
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
      arguments: { question: "anything", file_ids: [ref] },
    });
    const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
    expect(errored.isError).toBeFalsy();
  });

  it("composite slugifies filenames with spaces / non-ASCII chars (copy-paste-friendly)", async () => {
    const { server } = await setupServer("workbench-slugify");
    const sessionId = "session-slugify";
    // Real-world-ish filename: Swedish, spaces, mixed case, an extension.
    const oddName = "Stöd för OpenTelemetry-loggning.md";
    const file = new File(["slugify fixture"], oddName, { type: "text/plain" });
    const upload = await uploadForSession(server, sessionId, file);
    // The composite slug-portion is lowercase ASCII with dashes — no spaces,
    // no diacritics, but `.md` extension preserved.
    expect(upload.file_id).toMatch(/^stod-for-opentelemetry-loggning\.md#[0-9a-f-]{36}$/);
    const parsed = parseFileRef(upload.file_id);
    expect(parsed.uuid).toMatch(/^[0-9a-f-]{36}$/);

    await processFileIngest(parsed.uuid, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });
    // qa accepts the composite — slug round-trips through the integrity check.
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
      arguments: { question: "anything", file_ids: [upload.file_id] },
    });
    const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
    expect(errored.isError).toBeFalsy();
  });

  // ---------------------------------------------------------------------
  // Staging tier (`/api/uploads` + `staged_file`) — uniform LLM trace for
  // both host-without-storage and Claude-Workspace-style hosts.
  // ---------------------------------------------------------------------

  it("performStagedUpload: lands bytes in staged_file + S3, returns a staging URL", async () => {
    const file = new File(["staged content"], "fixture.txt", { type: "text/plain" });
    const result = await performStagedUpload(file);
    expect(result.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(result.url).toBe(`http://localhost:3001/api/uploads/${result.id}`);
    expect(result.name).toBe("fixture.txt");
    expect(result.mime_type).toMatch(/^text\/plain/);
    expect(result.size_bytes).toBe(Buffer.byteLength("staged content"));
    // Row + S3 object exist.
    const [row] = await db.select().from(stagedFile).where(eq(stagedFile.id, result.id));
    expect(row).toBeDefined();
    expect(row?.storageKey).toMatch(/^staged\//);
    expect(new Date(row!.expiresAt).getTime()).toBeGreaterThan(Date.now());
    const fetched = await s3Storage().get(row!.storageKey);
    const chunks: Buffer[] = [];
    for await (const c of fetched) chunks.push(c as Buffer);
    expect(Buffer.concat(chunks).toString("utf8")).toBe("staged content");
  });

  it("performStagedUpload: rejects unsupported MIME types", async () => {
    const file = new File(["binary"], "thing.bin", { type: "application/octet-stream" });
    await expect(performStagedUpload(file)).rejects.toMatchObject({
      status: 415,
      name: "StagedUploadError",
    });
  });

  it("rejects audio uploads — transcription is exclusive to the audio-transcription template", async () => {
    const { server } = await setupServer("workbench-no-audio");
    const file = new File(["fake-mp3-bytes"], "meeting.mp3", { type: "audio/mpeg" });
    await expect(performMcpUpload(server, "session-no-audio", file)).rejects.toMatchObject({
      status: 415,
      name: "McpUploadError",
    });
  });

  it("performStagedUpload: rejects empty files", async () => {
    const file = new File([], "empty.txt", { type: "text/plain" });
    await expect(performStagedUpload(file)).rejects.toMatchObject({
      status: 400,
      name: "StagedUploadError",
    });
  });

  it("GET /api/uploads/[id]: download is scoped to the staging key", async () => {
    const minter = await createApiKey({ name: "stage minter" });
    const other = await createApiKey({ name: "other integration" });
    const file = new File(["scoped bytes"], "scoped.txt", { type: "text/plain" });
    const staged = await performStagedUpload(file, { mintedByApiKeyId: minter.id });

    const get = (bearer: string) =>
      STAGED_GET(
        new Request(`http://localhost:3001/api/uploads/${staged.id}`, {
          headers: { authorization: `Bearer ${bearer}` },
        }),
        { params: Promise.resolve({ id: staged.id }) },
      );

    // Foreign key → 404 (no existence oracle), minting key → the bytes.
    expect((await get(other.cleartext)).status).toBe(404);
    const ok = await get(minter.cleartext);
    expect(ok.status).toBe(200);
    expect(await ok.text()).toBe("scoped bytes");
  });

  it("ingest_urls: ingests a staged file non-destructively (staged row survives for re-ingest)", async () => {
    const { server } = await setupServer("workbench-stage-consume");
    const sessionId = "session-stage-consume";

    // Stage via the shared helper.
    const file = new File(["Staged-then-ingested fixture."], "stage.txt", { type: "text/plain" });
    const staged = await performStagedUpload(file);
    // Sanity: row + S3 object are present.
    const [stagedRowBefore] = await db
      .select()
      .from(stagedFile)
      .where(eq(stagedFile.id, staged.id));
    expect(stagedRowBefore).toBeDefined();
    const stagedKey = stagedRowBefore!.storageKey;

    // Drive the LLM's wire path: hand the URL to `ingest_urls`. Inject a
    // wait that runs `processFileIngest` synchronously so the tool returns
    // status=ready (worker isn't running in tests).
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
      name: "ingest_urls",
      arguments: { urls: [staged.url] },
    });
    const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
    expect(errored.isError).toBeFalsy();
    const payload = JSON.parse(errored.content[0]!.text ?? "{}") as {
      files: Array<{ file_id: string; status: string }>;
      workspace_id?: string;
    };
    expect(payload.files).toHaveLength(1);
    expect(payload.files[0]!.status).toBe("ready");
    expect(payload.files[0]!.file_id).toMatch(/^stage\.txt#[0-9a-f-]{36}$/);
    // The tool minted (or resumed) a workspace and returned its handle.
    expect(payload.workspace_id).toMatch(/^ws_[0-9a-f-]{36}$/);

    // MCP-scoped row exists + has chunks, scoped to the minted workspace.
    const newUuid = uuidOf(payload.files[0]!.file_id);
    const [mcpRow] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, newUuid));
    expect(mcpRow?.mcpServerId).toBe(server.id);
    expect(mcpRow?.workspaceId).toBe(payload.workspace_id);
    expect(mcpRow?.status).toBe("ready");
    const chunks = await db.select().from(chunk).where(eq(chunk.uploadedFileId, newUuid));
    expect(chunks.length).toBeGreaterThan(0);

    // Staged row + S3 object survive ingest — the staging URL stays valid until
    // its TTL so it can be re-ingested (non-destructive consume).
    const [stagedAfter] = await db.select().from(stagedFile).where(eq(stagedFile.id, staged.id));
    expect(stagedAfter).toBeDefined();
    await expect(s3Storage().get(stagedKey)).resolves.toBeDefined();
  });

  it("ingest_urls: surfaces a per-URL 404 when a staging id doesn't exist; other URLs unaffected", async () => {
    const { server } = await setupServer("workbench-stage-missing");
    const sessionId = "session-stage-missing";

    // One valid stage + one bogus uuid.
    const file = new File(["valid"], "good.txt", { type: "text/plain" });
    const good = await performStagedUpload(file);
    const bogus = `http://localhost:3001/api/uploads/${crypto.randomUUID()}`;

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
      name: "ingest_urls",
      arguments: { urls: [good.url, bogus] },
    });
    const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
    expect(errored.isError).toBeFalsy(); // mixed success — overall NOT failed
    const payload = JSON.parse(errored.content[0]!.text ?? "{}") as {
      files: Array<{ file_id?: string; error?: string; status?: string }>;
    };
    expect(payload.files).toHaveLength(2);
    expect(payload.files[0]!.status).toBe("ready");
    expect(payload.files[1]!.error).toMatch(/not found|expired/i);
  });

  it("cleanupExpiredStagedFiles: purges expired rows + S3 objects", async () => {
    const file = new File(["expire me"], "expire.txt", { type: "text/plain" });
    const staged = await performStagedUpload(file);
    const [row] = await db.select().from(stagedFile).where(eq(stagedFile.id, staged.id));
    expect(row).toBeDefined();
    const storageKey = row!.storageKey;

    // Backdate expiry into the past, run cleanup.
    await db
      .update(stagedFile)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(stagedFile.id, staged.id));

    const result = await cleanupExpiredStagedFiles({ now: new Date() });
    expect(result.purged).toBeGreaterThanOrEqual(1);

    const [after] = await db.select().from(stagedFile).where(eq(stagedFile.id, staged.id));
    expect(after).toBeUndefined();
    await expect(s3Storage().get(storageKey)).rejects.toThrow();
  });

  it("rejects an upload targeting an unknown surface id", async () => {
    // Neither an `mcp_server` row nor a `service_channel` row — the surface
    // does not exist, so the upload cannot be scoped anywhere.
    const file = new File(["x"], "x.txt", { type: "text/plain" });
    await expect(
      performMcpUpload(
        { id: "99999999-9999-9999-9999-999999999999", slug: "ghost" },
        "any-session",
        file,
      ),
    ).rejects.toMatchObject({ status: 404 });
  });
});

describe("file-workbench: multi-server disambiguation", () => {
  it("auto-scopes ingest/qa descriptions per server so two servers' tools read differently", async () => {
    const { server: serverA } = await setupServer("scope-a");
    const { server: serverB } = await setupServer("scope-b");
    const { client: clientA } = await connectedClient(serverA.id, serverA.slug, "s-a");
    const { client: clientB } = await connectedClient(serverB.id, serverB.slug, "s-b");

    const toolsA = await clientA.listTools();
    const toolsB = await clientB.listTools();
    const ingestA = toolsA.tools.find((t) => t.name === "ingest_urls")!;
    const ingestB = toolsB.tools.find((t) => t.name === "ingest_urls")!;
    const qaA = toolsA.tools.find((t) => t.name === "qa")!;

    // Each ingest description names its own server and carries the co-location
    // reminder; the two are no longer byte-identical.
    expect(ingestA.description).toMatch(/This is the .*scope-a.* MCP server/);
    expect(ingestB.description).toMatch(/This is the .*scope-b.* MCP server/);
    expect(ingestA.description).toContain("only visible to the server it was ingested on");
    expect(ingestA.description).not.toBe(ingestB.description);
    // qa is scoped too (the follow-up call must stay on the same server).
    expect(qaA.description).toMatch(/This is the .*scope-a.* MCP server/);
  });

  it("qa: a file_id from another server returns a corrective, server-named error", async () => {
    const { server: serverA } = await setupServer("origin-a");
    const { server: serverB } = await setupServer("other-b");
    const session = "shared-session";

    // Ingest a file on server A.
    const file = new File(["Cross-server routing fixture."], "memo.txt", { type: "text/plain" });
    const upload = await uploadForSession(serverA, session, file);
    await processFileIngest(uuidOf(upload.file_id), {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });

    // Call qa on server B with A's file_id (same session id) — wrong server.
    const { client } = await connectedClient(serverB.id, serverB.slug, session, {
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
      arguments: { question: "what does it say?", file_ids: [upload.file_id] },
    });
    const errored = result as { isError?: boolean; content: Array<{ text?: string }> };
    expect(errored.isError).toBe(true);
    const text = errored.content[0]?.text ?? "";
    // Names THIS server and hints that a file_id is bound to its origin server,
    // while staying opaque about whether the id exists elsewhere.
    expect(text).toMatch(/other-b/);
    expect(text).toContain("only works on the server it was ingested on");
  });
});

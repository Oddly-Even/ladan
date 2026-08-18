/**
 * Workspace handles (SEP-2567 pattern) over the real runtime endpoint:
 *   - `ingest_urls` mints a workspace and returns the `ws_…` handle;
 *   - a FRESH protocol session that passes the handle sees the same files
 *     (the fresh-connection-per-completion host model — no session reuse);
 *   - a handle from another channel is refused (scope-opaque);
 *   - an expired handle is refused;
 *   - with no handle, a caller with a forwarded identity resumes their most
 *     recent workspace (`resolveWorkspace` principal fallback).
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createApiKey } from "@/lib/auth/api-keys";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { attachServiceChannel, createService } from "@/lib/services/store";
import { processFileIngest } from "@/lib/files/process-file-ingest";
import { resolveWorkspace } from "@/lib/mcp/tools/session-files/workspace";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { CallerIdentity } from "@/lib/auth/oauth/types";
import { uploadedFile } from "@/lib/db/schema";
import { eq, isNotNull, and } from "drizzle-orm";
import { closeQueueConnections } from "@/lib/queue/queues";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";
import { startMcpRouteServer, type McpRouteServer } from "../helpers/mcp-route-server";
import { TEST_MCP_PROTOCOL_VERSION } from "../helpers/mcp-protocol";
import { mintTestWorkspace } from "../helpers/workspace";
import "@/mcp-templates";

const DIM = 1536;

let httpServer: McpRouteServer;

afterAll(async () => {
  await httpServer?.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  httpServer ??= await startMcpRouteServer();
  await db.execute(
    sql`TRUNCATE uploaded_file, workspace, service, service_channel, service_collection, api_key, api_key_collection, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function publishFileChannel(slug: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `WS ${slug}`,
    apiKey: "sk-test-XXXX",
  });
  const model = await createEmbeddingModel({
    name: `Embed ${slug}`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const col = await createCollection({ slug, name: slug, embeddingModelId: model.id });
  const svc = await createService({ slug, name: slug });
  const grant = await createApiKey({ name: slug, surfaces: ["mcp"], collectionIds: [col.id] });
  const channel = await attachServiceChannel(svc.id, grant.id, slug, "direct_mcp", {});
  return { channel, grant };
}

type JsonRpcCall = { method: string; params?: Record<string, unknown> };

async function rpc(
  url: string,
  bearer: string,
  call: JsonRpcCall,
  sessionId?: string,
): Promise<{ status: number; body: Record<string, unknown>; sessionId: string | null }> {
  const res = await fetch(url, {
    method: "POST",
    headers: {
      authorization: `Bearer ${bearer}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...call }),
  });
  const text = await res.text();
  let body: Record<string, unknown> = {};
  try {
    body = text.length > 0 ? JSON.parse(text) : {};
  } catch {
    body = { raw: text };
  }
  return { status: res.status, body, sessionId: res.headers.get("mcp-session-id") };
}

async function openSession(url: string, bearer: string): Promise<string> {
  const init = await rpc(url, bearer, {
    method: "initialize",
    params: {
      protocolVersion: TEST_MCP_PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "workspace-test", version: "1.0.0" },
    },
  });
  expect(init.status).toBe(200);
  return init.sessionId!;
}

async function callTool(
  url: string,
  bearer: string,
  sessionId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<{ isError?: boolean; content: Array<{ type: string; text?: string }> }> {
  const call = await rpc(
    url,
    bearer,
    { method: "tools/call", params: { name, arguments: args } },
    sessionId,
  );
  expect(call.status).toBe(200);
  return call.body.result as { isError?: boolean; content: Array<{ type: string; text?: string }> };
}

/** Loopback fixture serving one text file. */
async function startTextFileServer(
  text: string,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server: Server = createServer((req, res) => {
    if (req.url === "/file.txt") {
      const body = Buffer.from(text, "utf8");
      res.writeHead(200, { "Content-Type": "text/plain", "Content-Length": String(body.length) });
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

/** Ingest one URL over the wire, driving the ingest worker inline. Returns the parsed payload. */
async function ingestOverWire(url: string, bearer: string, sessionId: string, fileUrl: string) {
  const callPromise = callTool(url, bearer, sessionId, "ingest_urls", { urls: [fileUrl] });
  // No worker in tests: flip the pending row ourselves once it exists.
  let pendingId: string | null = null;
  for (let i = 0; i < 200 && !pendingId; i++) {
    const [row] = await db
      .select({ id: uploadedFile.id })
      .from(uploadedFile)
      .where(and(isNotNull(uploadedFile.workspaceId), eq(uploadedFile.status, "queued")))
      .limit(1);
    if (row) pendingId = row.id;
    else await new Promise((r) => setTimeout(r, 50));
  }
  expect(pendingId).toBeTruthy();
  await processFileIngest(pendingId!, {
    embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
  });
  const result = await callPromise;
  expect(result.isError).not.toBe(true);
  return JSON.parse(result.content[0]!.text ?? "{}") as {
    files: Array<{ file_id: string; status: string }>;
    workspace_id?: string;
  };
}

describe("workspace handles", () => {
  it("survives a fresh protocol session when the handle is passed", async () => {
    const { channel, grant } = await publishFileChannel("ws-continuity");
    const url = httpServer.runtimeEndpoint(channel.channelRef);
    const fixture = await startTextFileServer("Workspace continuity fixture.\n");
    try {
      const sessionA = await openSession(url, grant.cleartext);
      const payload = await ingestOverWire(
        url,
        grant.cleartext,
        sessionA,
        `${fixture.url}/file.txt`,
      );
      expect(payload.workspace_id).toMatch(/^ws_/);
      expect(payload.files[0]!.status).toBe("ready");

      // A COMPLETELY fresh session — the per-completion reconnect model.
      const sessionB = await openSession(url, grant.cleartext);
      const listed = await callTool(url, grant.cleartext, sessionB, "list_files", {
        workspace_id: payload.workspace_id,
      });
      expect(listed.isError).not.toBe(true);
      const text = listed.content[0]!.text ?? "";
      expect(text).toContain("file.txt");
    } finally {
      await fixture.close();
    }
  });

  it("implicitly resumes the same workspace within one transport session", async () => {
    const { channel, grant } = await publishFileChannel("ws-implicit");
    const url = httpServer.runtimeEndpoint(channel.channelRef);
    const fixture = await startTextFileServer("Implicit continuity fixture.\n");
    try {
      const session = await openSession(url, grant.cleartext);
      const payload = await ingestOverWire(
        url,
        grant.cleartext,
        session,
        `${fixture.url}/file.txt`,
      );
      // Same session, NO handle passed — origin-session continuity resolves
      // the workspace the ingest minted.
      const listed = await callTool(url, grant.cleartext, session, "list_files", {});
      expect(listed.content[0]!.text ?? "").toContain("file.txt");
      const call = await rpc(
        url,
        grant.cleartext,
        { method: "tools/call", params: { name: "list_files", arguments: {} } },
        session,
      );
      const structured = (call.body.result as { structuredContent?: { workspace_id?: string } })
        .structuredContent;
      expect(structured?.workspace_id).toBe(payload.workspace_id);
    } finally {
      await fixture.close();
    }
  });

  it("refuses a handle minted on another channel, scope-opaquely", async () => {
    const a = await publishFileChannel("ws-chan-a");
    const b = await publishFileChannel("ws-chan-b");
    const foreign = await mintTestWorkspace({ mcpServerId: a.channel.id });
    const url = httpServer.runtimeEndpoint(b.channel.channelRef);
    const session = await openSession(url, b.grant.cleartext);
    const res = await callTool(url, b.grant.cleartext, session, "list_files", {
      workspace_id: foreign,
    });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text ?? "").toContain("unknown, expired, or foreign workspace_id");
  });

  it("refuses an expired handle", async () => {
    const { channel, grant } = await publishFileChannel("ws-expired");
    const expired = await mintTestWorkspace({
      mcpServerId: channel.id,
      expiresAt: new Date(Date.now() - 1000),
    });
    const url = httpServer.runtimeEndpoint(channel.channelRef);
    const session = await openSession(url, grant.cleartext);
    const res = await callTool(url, grant.cleartext, session, "list_files", {
      workspace_id: expired,
    });
    expect(res.isError).toBe(true);
    expect(res.content[0]!.text ?? "").toContain("unknown, expired, or foreign workspace_id");
  });

  it("resolves an identity-bound caller's latest workspace without a handle", async () => {
    const { channel } = await publishFileChannel("ws-principal");
    const caller = {
      sub: "user-1",
      issuer: "https://idp.example.test",
      email: null,
      name: null,
      preferredUsername: null,
      scopes: [],
      roles: [],
      groups: [],
      tenant: null,
      assurance: "verified",
      source: "oauth",
      claims: {},
    } as unknown as CallerIdentity;
    const ctx = {
      mcpServerId: channel.id,
      mcpServerSlug: "ws-principal",
      publicBaseUrl: "http://localhost:3000",
      caller,
    } as ToolContext;

    const minted = await resolveWorkspace({ ctx, create: true });
    expect(minted).toMatch(/^ws_/);
    // A later call — different transport session, NO handle — finds it again.
    const resumed = await resolveWorkspace({ ctx, sessionId: "some-other-session", create: false });
    expect(resumed).toBe(minted);
    // A DIFFERENT principal does not.
    const otherCtx = {
      ...ctx,
      caller: { ...caller, sub: "user-2" } as CallerIdentity,
    } as ToolContext;
    const other = await resolveWorkspace({ ctx: otherCtx, create: false });
    expect(other).toBeNull();
  });

  it("denies another principal's explicit handle", async () => {
    const { channel } = await publishFileChannel("ws-foreign-principal");
    const handle = await mintTestWorkspace({
      mcpServerId: channel.id,
      principalKey: "https://idp.example.test#user-1",
    });
    const intruder = {
      mcpServerId: channel.id,
      mcpServerSlug: "ws-foreign-principal",
      publicBaseUrl: "http://localhost:3000",
      caller: {
        sub: "user-2",
        issuer: "https://idp.example.test",
        email: null,
        name: null,
        preferredUsername: null,
        scopes: [],
        roles: [],
        groups: [],
        tenant: null,
        assurance: "verified",
        source: "oauth",
        claims: {},
      } as unknown as CallerIdentity,
    } as ToolContext;
    await expect(
      resolveWorkspace({ ctx: intruder, requested: handle, create: false }),
    ).rejects.toThrow(/unknown, expired, or foreign/);
    // And an anonymous caller can't use an identity-bound handle either.
    const anonymous = { ...intruder, caller: null } as ToolContext;
    await expect(
      resolveWorkspace({ ctx: anonymous, requested: handle, create: false }),
    ).rejects.toThrow(/unknown, expired, or foreign/);
  });
});

/**
 * Phase 2: file-workbench over the OpenAPI projection.
 *
 * The blocker file-workbench faced over REST was session continuity — `ingest`
 * mints a file_id, a later `qa`/`list_files` must see the same per-session
 * store. We derive that session from OpenWebUI's per-chat `X-Session-Id` header
 * (namespaced by the api key). These tests drive the real route handlers and
 * assert:
 *   - session tools appear in the spec for `api_key` servers, absent for `none`;
 *   - a file seeded under chat A's derived session is visible to a `list_files`
 *     call carrying `X-Session-Id: chatA` on the same key — and invisible to a
 *     different chat id, and to a different api key (the namespacing boundary);
 *   - a session tool with no `X-Session-Id` is rejected with 400.
 *
 * `performMcpUpload` seeds a file directly under a session id (no worker / no
 * embedding needed for `list_files`), and `restSessionKey` derives the exact id
 * the route will compute from the header — so the test isn't coupled to the hash.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCompletionModel } from "@/lib/providers/completion-models";
import { createMcpServerFromTemplate, type McpServerAuthInput } from "@/lib/mcp/mcp-servers";
import { createApiKey } from "@/lib/auth/api-keys";
import { performMcpUpload } from "@/lib/files/mcp-upload";
import { restSessionKey } from "@/lib/mcp/rest-projection";
import { closeQueueConnections } from "@/lib/queue/queues";

import { GET as openapiGet } from "@/app/mcp/[slug]/openapi.json/route";
import { POST as toolPost } from "@/app/mcp/[slug]/tools/[toolName]/route";
import "@/mcp-templates";

const DIM = 1536;

function getOpenApi(slug: string, headers: Record<string, string> = {}): Promise<Response> {
  const req = new Request(`http://localhost/mcp/${slug}/openapi.json`, { method: "GET", headers });
  return openapiGet(req, { params: Promise.resolve({ slug }) });
}

function callTool(
  slug: string,
  toolName: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  const req = new Request(`http://localhost/mcp/${slug}/tools/${toolName}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return toolPost(req, { params: Promise.resolve({ slug, toolName }) });
}

async function fileWorkbenchServer(slug: string, auth: McpServerAuthInput) {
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
  const chat = await createCompletionModel({
    name: `${slug}-chat`,
    providerCredentialId: cred.id,
    modelName: "gpt-4o-mini",
  });
  return createMcpServerFromTemplate({
    slug,
    name: `Workbench ${slug}`,
    templateId: "file-workbench",
    parameterValues: {
      embedding_model_id: model.id,
      completion_model_id: chat.id,
      file_ttl_hours: 24,
      max_files_per_session: 20,
    },
    auth,
  });
}

describe("OpenAPI file-workbench projection (session continuity)", () => {
  beforeEach(async () => {
    await db.execute(
      sql`TRUNCATE mcp_server, collection, embedding_model, completion_model, embedding_cache, provider_credential, uploaded_file, staged_file, api_key, audit_log RESTART IDENTITY CASCADE`,
    );
  });
  afterAll(async () => {
    await closeQueueConnections();
  });

  it("lists session-scoped file tools in the spec for api_key servers", async () => {
    const server = await fileWorkbenchServer("fw-spec", { mode: "api_key" });
    const key = await createApiKey({
      name: "k",
      scopeKind: "restricted",
      mcpServerIds: [server.id],
    });

    const res = await getOpenApi(server.slug, { authorization: `Bearer ${key.cleartext}` });
    expect(res.status).toBe(200);
    const spec = (await res.json()) as { paths: Record<string, unknown> };
    expect(spec.paths["/tools/list_files"]).toBeDefined();
    expect(spec.paths["/tools/ingest_urls"]).toBeDefined();
  });

  it("omits session tools from none-auth servers (spec + call)", async () => {
    const server = await fileWorkbenchServer("fw-none", { mode: "none" });

    const res = await getOpenApi(server.slug);
    expect(res.status).toBe(200);
    const spec = (await res.json()) as { paths: Record<string, unknown> };
    expect(spec.paths["/tools/list_files"]).toBeUndefined();
    expect((await callTool(server.slug, "list_files", {})).status).toBe(404);
  });

  it("threads X-Session-Id so a file is scoped to its chat + api key", async () => {
    const server = await fileWorkbenchServer("fw-cont", { mode: "api_key" });
    const keyA = await createApiKey({
      name: "A",
      scopeKind: "restricted",
      mcpServerIds: [server.id],
    });
    const keyB = await createApiKey({
      name: "B",
      scopeKind: "restricted",
      mcpServerIds: [server.id],
    });

    // Seed a file under chat A's derived session — exactly what the route computes.
    const sessionA = restSessionKey(keyA.id, "chatA");
    await performMcpUpload(
      server.slug,
      sessionA,
      new File(["hello phase2"], "phase2-doc.txt", { type: "text/plain" }),
    );

    const visible = async (token: string, chatId: string) => {
      const res = await callTool(
        server.slug,
        "list_files",
        {},
        { authorization: `Bearer ${token}`, "x-session-id": chatId },
      );
      expect(res.status).toBe(200);
      return JSON.stringify(await res.json()).includes("phase2-doc.txt");
    };

    // Same chat + same key → visible.
    expect(await visible(keyA.cleartext, "chatA")).toBe(true);
    // Different chat, same key → not visible.
    expect(await visible(keyA.cleartext, "chatB")).toBe(false);
    // Same chat id, different api key → not visible (namespacing boundary).
    expect(await visible(keyB.cleartext, "chatA")).toBe(false);
  });

  it("falls back to X-OpenWebUI-Chat-Id (server-side global tool servers)", async () => {
    // Global/admin tool servers are called server-side, where OpenWebUI never
    // sends X-Session-Id — only X-OpenWebUI-Chat-Id (when forwarding is on). The
    // chat id keys the same per-chat session, so a file seeded under it is visible.
    const server = await fileWorkbenchServer("fw-chatid", { mode: "api_key" });
    const key = await createApiKey({
      name: "k",
      scopeKind: "restricted",
      mcpServerIds: [server.id],
    });

    const session = restSessionKey(key.id, "chat-xyz");
    await performMcpUpload(
      server.slug,
      session,
      new File(["server-side"], "serverside-doc.txt", { type: "text/plain" }),
    );

    const res = await callTool(
      server.slug,
      "list_files",
      {},
      { authorization: `Bearer ${key.cleartext}`, "x-openwebui-chat-id": "chat-xyz" },
    );
    expect(res.status).toBe(200);
    expect(JSON.stringify(await res.json())).toContain("serverside-doc.txt");
  });

  it("400s a session tool called without X-Session-Id", async () => {
    const server = await fileWorkbenchServer("fw-nosession", { mode: "api_key" });
    const key = await createApiKey({
      name: "k",
      scopeKind: "restricted",
      mcpServerIds: [server.id],
    });

    const res = await callTool(
      server.slug,
      "list_files",
      {},
      { authorization: `Bearer ${key.cleartext}` },
    );
    expect(res.status).toBe(400);
  });
});

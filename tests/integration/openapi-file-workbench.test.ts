/**
 * Phase 2: file-workbench over the OpenAPI projection — runtime channels.
 *
 * The blocker file-workbench faced over REST was session continuity — `ingest`
 * mints a file_id, a later `qa`/`list_files` must see the same per-session
 * store. We derive that session from OpenWebUI's per-chat `X-Session-Id` header
 * (namespaced by the api key). These tests drive the real runtime projection
 * routes (`/mcp/runtime/{channelRef}/…`) and assert:
 *   - session tools appear in the spec for `api_key` channels, absent for `none`;
 *   - a file seeded under chat A's derived session is visible to a `list_files`
 *     call carrying `X-Session-Id: chatA` on the channel's own bearer — and
 *     invisible to a different chat id, and to a different channel presenting
 *     its own bearer (the namespacing boundary: the session key mixes the grant
 *     id, and storage keys mix the surface id);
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
import { performMcpUpload } from "@/lib/files/mcp-upload";
import { mintTestWorkspace } from "../helpers/workspace";
import { restSessionKey } from "@/lib/mcp/rest-projection";
import { closeQueueConnections } from "@/lib/queue/queues";
import { seedWorkbenchChannel } from "../helpers/seed-collection";

import { GET as openapiGet } from "@/app/mcp/runtime/[channelRef]/openapi.json/route";
import { POST as toolPost } from "@/app/mcp/runtime/[channelRef]/tools/[toolName]/route";
import "@/mcp-templates";

const DIM = 1536;

function getOpenApi(channelRef: string, headers: Record<string, string> = {}): Promise<Response> {
  const req = new Request(`http://localhost/mcp/runtime/${channelRef}/openapi.json`, {
    method: "GET",
    headers,
  });
  return openapiGet(req, { params: Promise.resolve({ channelRef }) });
}

function callTool(
  channelRef: string,
  toolName: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> {
  const req = new Request(`http://localhost/mcp/runtime/${channelRef}/tools/${toolName}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return toolPost(req, { params: Promise.resolve({ channelRef, toolName }) });
}

/**
 * Deployment defaults (the runtime surface takes no per-endpoint model params)
 * + a collection-less workbench channel. The first created models auto-default.
 */
async function fileWorkbenchChannel(
  slug: string,
  credentialMode?: "api_key" | "none",
  opts?: { skipModels?: boolean },
) {
  if (!opts?.skipModels) {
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
  }
  const { surface, grant, channel } = await seedWorkbenchChannel(slug, {
    ...(credentialMode ? { credentialMode } : {}),
  });
  return {
    surface,
    grant,
    channelRef: channel.channelRef,
    bearer: grant.cleartext,
  };
}

describe("OpenAPI file-workbench projection (session continuity)", () => {
  beforeEach(async () => {
    await db.execute(
      sql`TRUNCATE service, service_channel, service_collection, collection, embedding_model, completion_model, embedding_cache, provider_credential, uploaded_file, staged_file, workspace, api_key, api_key_collection, audit_log RESTART IDENTITY CASCADE`,
    );
  });
  afterAll(async () => {
    await closeQueueConnections();
  });

  it("lists session-scoped file tools in the spec for api_key channels", async () => {
    const ch = await fileWorkbenchChannel("fw-spec");

    const res = await getOpenApi(ch.channelRef, { authorization: `Bearer ${ch.bearer}` });
    expect(res.status).toBe(200);
    const spec = (await res.json()) as { paths: Record<string, unknown> };
    expect(spec.paths["/tools/list_files"]).toBeDefined();
    expect(spec.paths["/tools/ingest_urls"]).toBeDefined();
  });

  it("omits session tools from none-auth channels (spec + call)", async () => {
    const ch = await fileWorkbenchChannel("fw-none", "none");

    const res = await getOpenApi(ch.channelRef);
    expect(res.status).toBe(200);
    const spec = (await res.json()) as { paths: Record<string, unknown> };
    expect(spec.paths["/tools/list_files"]).toBeUndefined();
    expect((await callTool(ch.channelRef, "list_files", {})).status).toBe(404);
  });

  it("threads X-Session-Id so a file is scoped to its chat + channel grant", async () => {
    const chA = await fileWorkbenchChannel("fw-cont-a");
    const chB = await fileWorkbenchChannel("fw-cont-b", undefined, { skipModels: true });

    // Seed a file in a workspace bound to chat A's derived session — the
    // origin-session lookup is what the projection's threaded session resolves.
    const wsA = await mintTestWorkspace({
      mcpServerId: chA.surface.id,
      originMcpSessionId: restSessionKey(chA.grant.id, "chatA"),
    });
    await performMcpUpload(
      chA.surface,
      wsA,
      new File(["hello phase2"], "phase2-doc.txt", { type: "text/plain" }),
    );

    const visible = async (ch: typeof chA, chatId: string) => {
      const res = await callTool(
        ch.channelRef,
        "list_files",
        {},
        { authorization: `Bearer ${ch.bearer}`, "x-session-id": chatId },
      );
      expect(res.status).toBe(200);
      return (await res.text()).includes("phase2-doc.txt");
    };

    // Same chat + same channel → visible.
    expect(await visible(chA, "chatA")).toBe(true);
    // Different chat, same channel → not visible.
    expect(await visible(chA, "chatB")).toBe(false);
    // Same chat id, different channel (its own bearer) → not visible (the
    // namespacing boundary: session key mixes the grant id).
    expect(await visible(chB, "chatA")).toBe(false);
  });

  it("falls back to X-OpenWebUI-Chat-Id (server-side global tool servers)", async () => {
    // Global/admin tool servers are called server-side, where OpenWebUI never
    // sends X-Session-Id — only X-OpenWebUI-Chat-Id (when forwarding is on). The
    // chat id keys the same per-chat session, so a file seeded under it is visible.
    const ch = await fileWorkbenchChannel("fw-chatid");

    const ws = await mintTestWorkspace({
      mcpServerId: ch.surface.id,
      originMcpSessionId: restSessionKey(ch.grant.id, "chat-xyz"),
    });
    await performMcpUpload(
      ch.surface,
      ws,
      new File(["server-side"], "serverside-doc.txt", { type: "text/plain" }),
    );

    const res = await callTool(
      ch.channelRef,
      "list_files",
      {},
      { authorization: `Bearer ${ch.bearer}`, "x-openwebui-chat-id": "chat-xyz" },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("serverside-doc.txt");
  });

  it("400s a session tool called without X-Session-Id", async () => {
    const ch = await fileWorkbenchChannel("fw-nosession");

    const res = await callTool(
      ch.channelRef,
      "list_files",
      {},
      { authorization: `Bearer ${ch.bearer}` },
    );
    expect(res.status).toBe(400);
  });
});

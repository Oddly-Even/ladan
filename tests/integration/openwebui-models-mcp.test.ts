/**
 * End-to-end MCP test for the derived OpenWebUI-admin surface
 * (`/mcp/openwebui-admin/{connectionId}` — no `mcp_server` row, no template):
 * the URL segment is the stored connection's id, the model-admin tools
 * materialize for a grant carrying the explicit-only `openwebui_admin`
 * capability, and a tool call flows through the builder → connection decrypt →
 * OpenWebUI client → (stubbed) HTTP. Confirms the read path, the
 * confirm-gated mutating path, and the capability gate. OpenWebUI itself is
 * stubbed via a fetch mock that passes loopback traffic through to the real
 * fetch (the route server rides on it).
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { openwebuiConnection } from "@/lib/db/schema";
import { createConnection } from "@/lib/openwebui/connection";
import { createApiKey } from "@/lib/auth/api-keys";
import { closeQueueConnections } from "@/lib/queue/queues";
import { startMcpRouteServer, type McpRouteServer } from "../helpers/mcp-route-server";
import { TEST_MCP_PROTOCOL_VERSION } from "../helpers/mcp-protocol";
import "@/mcp-templates";

let httpServer: McpRouteServer;

afterAll(async () => {
  await httpServer?.close();
  await db.delete(openwebuiConnection);
  await closeQueueConnections();
});

let connectionId: string;
let adminBearer: string;

beforeEach(async () => {
  httpServer ??= await startMcpRouteServer();
  await db.execute(sql`TRUNCATE api_key, api_key_collection RESTART IDENTITY CASCADE`);
  await db.delete(openwebuiConnection);
  const conn = await createConnection({
    label: "Prod",
    baseUrl: "https://chat.example.org",
    adminToken: "admin-token-xyz",
  });
  connectionId = conn.id;
  const grant = await createApiKey({
    name: "owui admin",
    surfaces: ["mcp"],
    capabilities: ["openwebui_admin"],
  });
  adminBearer = grant.cleartext;
});

afterEach(() => vi.unstubAllGlobals());

/**
 * Minimal in-memory OpenWebUI; returns the recorded update body for
 * assertions. Loopback URLs (the MCP route server) fall through to the real
 * fetch so the wire keeps working under the stub.
 */
function stubOpenWebUi() {
  const realFetch = fetch;
  const updates: { url: string; body: unknown }[] = [];
  const fn = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("127.0.0.1") || url.includes("localhost")) {
      return realFetch(input as never, init);
    }
    const method = init?.method ?? "GET";
    const json = (body: unknown, status = 200) =>
      ({ ok: status < 300, status, text: async () => JSON.stringify(body) }) as Response;

    if (url.endsWith("/api/v1/models/export")) return json([{ id: "m1", name: "Model One" }]);
    if (url.includes("/api/v1/models/model?id=")) {
      return json({ id: "m1", name: "Model One", params: { temperature: 0.2, system: "old" } });
    }
    if (url.endsWith("/api/v1/models/model/update") && method === "POST") {
      updates.push({ url, body: JSON.parse(init!.body as string) });
      return json({ id: "m1", updated: true });
    }
    return json({}, 404);
  });
  vi.stubGlobal("fetch", fn);
  return { updates };
}

type JsonRpcCall = { method: string; params?: Record<string, unknown> };
type ToolResult = {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
};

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

const INITIALIZE: JsonRpcCall = {
  method: "initialize",
  params: {
    protocolVersion: TEST_MCP_PROTOCOL_VERSION,
    capabilities: {},
    clientInfo: { name: "owui-admin-test", version: "1.0.0" },
  },
};

/** The mount's flat surface (discovery is its default — flat lists everything). */
function mountUrl(): string {
  return `${httpServer.endpoint("openwebui-admin")}/${connectionId}?tools=flat`;
}

function toolText(result: ToolResult): string {
  return result.content?.find((c) => c.type === "text")?.text ?? "";
}

async function callTool(
  url: string,
  bearer: string,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  const init = await rpc(url, bearer, INITIALIZE);
  expect(init.status).toBe(200);
  const res = await rpc(
    url,
    bearer,
    { method: "tools/call", params: { name, arguments: args } },
    init.sessionId!,
  );
  expect(res.status).toBe(200);
  return res.body.result as ToolResult;
}

describe("the derived OpenWebUI-admin surface", () => {
  it("exposes the model-admin tools to an openwebui_admin grant, with no mcp_server row", async () => {
    const url = mountUrl();
    const init = await rpc(url, adminBearer, INITIALIZE);
    const list = await rpc(url, adminBearer, { method: "tools/list" }, init.sessionId!);
    const names = ((list.body.result as { tools?: { name: string }[] })?.tools ?? []).map(
      (t) => t.name,
    );
    expect(names).toEqual(
      expect.arrayContaining([
        "list_models",
        "list_base_models",
        "get_model",
        "update_model",
        "create_model",
        "toggle_model",
        "delete_model",
      ]),
    );
  });

  it("hides the tools from a grant without the capability", async () => {
    const plain = await createApiKey({ name: "plain", surfaces: ["mcp"] });
    const url = mountUrl();
    const init = await rpc(url, plain.cleartext, INITIALIZE);
    const list = await rpc(url, plain.cleartext, { method: "tools/list" }, init.sessionId!);
    const names = ((list.body.result as { tools?: { name: string }[] })?.tools ?? []).map(
      (t) => t.name,
    );
    expect(names).not.toContain("list_models");
    expect(names).not.toContain("update_model");
  });

  it("rejects an unknown connection id indistinguishably from a bad bearer", async () => {
    const unknown = await rpc(
      `${httpServer.endpoint("openwebui-admin")}/99999999-9999-9999-9999-999999999999`,
      adminBearer,
      INITIALIZE,
    );
    expect(unknown.status).toBe(401);
  });

  it("runs a read tool against the connected OpenWebUI", async () => {
    stubOpenWebUi();
    const res = await callTool(mountUrl(), adminBearer, "list_models", {});
    expect(res.isError).toBeFalsy();
    expect(toolText(res)).toContain("Model One");
  });

  it("requires confirmation before a mutating call, then performs it", async () => {
    const { updates } = stubOpenWebUi();
    const url = mountUrl();
    // No elicitation capability declared at initialize → needs-confirm fallback.
    const blocked = await callTool(url, adminBearer, "update_model", {
      model_id: "m1",
      system_prompt: "Be terse",
    });
    expect(toolText(blocked)).toContain("confirm: true");
    expect(updates).toHaveLength(0);

    const done = await callTool(url, adminBearer, "update_model", {
      model_id: "m1",
      system_prompt: "Be terse",
      confirm: true,
    });
    expect(done.isError).toBeFalsy();
    expect(updates).toHaveLength(1);
    // GET→merge→POST: system overridden, prior temperature preserved.
    expect(updates[0]!.body).toMatchObject({
      params: { system: "Be terse", temperature: 0.2 },
    });
  });
});

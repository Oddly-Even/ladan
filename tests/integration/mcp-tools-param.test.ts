/**
 * The `?tools=` exposure param on the live `/mcp/{slug}` endpoint, driven over
 * real streamable HTTP (loopback bridge + MCP Inspector CLI / plain fetch):
 *
 *   - `?tools=code` flips a flat server to the code surface; `?tools=flat,code`
 *     serves the union.
 *   - The management template *defaults* to discovery but the param overrides
 *     it (the old template-forced behavior is now just a default).
 *   - Invalid values (`flat,discovery`, unknown tokens) are a hard HTTP 400
 *     before any session handling.
 *   - The exposure is part of the session-map key: replaying a session id
 *     minted at `?tools=code` against `?tools=flat` must NOT serve the cached
 *     code-mode instance.
 *
 * Uses the `grounding` template — a single config-only tool — so no crawl,
 * embeddings, or models are needed.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { closeQueueConnections } from "@/lib/queue/queues";
import { startMcpRouteServer, type McpRouteServer } from "../helpers/mcp-route-server";
import { runInspector, type ToolsListResult } from "../helpers/mcp-inspector";
import { mintApiKeyForServer } from "../helpers/api-key";
// Side-effect: register the bundled templates.
import "@/mcp-templates";

let httpServer: McpRouteServer;

const GROUNDING_PARAMS = {
  organization_name: "Sundsvalls kommun",
  language: "sv-SE",
  timezone: "Europe/Stockholm",
};

beforeAll(async () => {
  httpServer = await startMcpRouteServer();
});

afterAll(async () => {
  await httpServer.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE mcp_server, api_key RESTART IDENTITY CASCADE`);
});

async function groundingServer(slug: string) {
  return createMcpServerFromTemplate({
    slug,
    name: `Grounding ${slug}`,
    templateId: "grounding",
    parameterValues: GROUNDING_PARAMS,
    auth: { mode: "none" },
  });
}

async function listNames(url: string, headers?: Record<string, string>): Promise<string[]> {
  const out = (await runInspector({ url, method: "tools/list", headers })) as ToolsListResult;
  return out.tools.map((t) => t.name);
}

/** Minimal streamable-HTTP POST (initialize / tools/list) via plain fetch. */
async function rpc(
  url: string,
  body: Record<string, unknown>,
  sessionId?: string,
): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(sessionId ? { "mcp-session-id": sessionId } : {}),
    },
    body: JSON.stringify(body),
  });
}

const INITIALIZE = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "tools-param-test", version: "0.0.0" },
  },
};

describe("?tools= exposure param over real HTTP", () => {
  it("?tools=code serves exactly the code-mode surface on a flat server", async () => {
    const server = await groundingServer("tp-code");
    const names = await listNames(`${httpServer.endpoint(server.slug)}?tools=code`);
    expect(names.sort()).toEqual(["run_code", "search_docs"]);
  });

  it("?tools=flat,code serves the union", async () => {
    const server = await groundingServer("tp-union");
    const names = await listNames(`${httpServer.endpoint(server.slug)}?tools=flat,code`);
    expect(names).toContain("get_chat_grounding");
    expect(names).toContain("search_docs");
    expect(names).toContain("run_code");
  });

  it("no param serves the flat default", async () => {
    const server = await groundingServer("tp-default");
    const names = await listNames(httpServer.endpoint(server.slug));
    expect(names).toContain("get_chat_grounding");
    expect(names).not.toContain("run_code");
    expect(names).not.toContain("search_tools");
  });

  it("the management template defaults to discovery but ?tools=code overrides it", async () => {
    const server = await createMcpServerFromTemplate({
      slug: "tp-mgmt",
      name: "Management tp",
      templateId: "management",
      parameterValues: {},
      auth: { mode: "api_key" },
    });
    const token = await mintApiKeyForServer(server.id, "tp-mgmt-key", {
      capabilities: ["management"],
    });
    const headers = { Authorization: `Bearer ${token}` };
    const endpoint = httpServer.endpoint(server.slug);

    const defaults = await listNames(endpoint, headers);
    expect(defaults).toContain("search_tools");
    expect(defaults).toContain("load_tools");
    expect(defaults).not.toContain("run_code");

    const code = await listNames(`${endpoint}?tools=code`, headers);
    expect(code.sort()).toEqual(["run_code", "search_docs"]);
  });

  it("a no-match search_tools on the management server returns a per-resource digest", async () => {
    const server = await createMcpServerFromTemplate({
      slug: "tp-mgmt-digest",
      name: "Management tp digest",
      templateId: "management",
      parameterValues: {},
      auth: { mode: "api_key" },
    });
    const token = await mintApiKeyForServer(server.id, "tp-mgmt-digest-key", {
      capabilities: ["management"],
    });
    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "tools/call",
      toolName: "search_tools",
      toolArgs: { query: "xyzzy frobnicate" },
      headers: { Authorization: `Bearer ${token}` },
    })) as { content: Array<{ text?: string }> };
    const text = out.content[0]?.text ?? "";
    expect(text).toContain("No tool matched");
    // The ~170-op catalog digests per registry resource instead of dumping
    // every name — the model re-searches with an area instead of giving up.
    expect(text).toMatch(/- [a-z-]+ \(\d+ tools?\):/);
    expect(text).toContain("collections");
  });

  it("rejects flat,discovery and unknown tokens with HTTP 400", async () => {
    const server = await groundingServer("tp-invalid");
    const endpoint = httpServer.endpoint(server.slug);

    const conflicting = await rpc(`${endpoint}?tools=flat,discovery`, INITIALIZE);
    expect(conflicting.status).toBe(400);
    const conflictingBody = (await conflicting.json()) as { error: string };
    expect(conflictingBody.error).toBe("invalid_tools_param");

    const bogus = await rpc(`${endpoint}?tools=bogus`, INITIALIZE);
    expect(bogus.status).toBe(400);

    const empty = await rpc(`${endpoint}?tools=`, INITIALIZE);
    expect(empty.status).toBe(400);
  });

  it("a session minted at ?tools=code does not leak its surface to ?tools=flat", async () => {
    const server = await groundingServer("tp-session");
    const endpoint = httpServer.endpoint(server.slug);

    const init = await rpc(`${endpoint}?tools=code`, INITIALIZE);
    expect(init.status).toBe(200);
    const sessionId = init.headers.get("mcp-session-id");
    expect(sessionId).toBeTruthy();

    // Same session id, different ?tools= → session-map miss → fresh flat build
    // via the reconstitute path, NOT the cached code-mode instance.
    const list = await rpc(
      `${endpoint}?tools=flat`,
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      sessionId!,
    );
    expect(list.status).toBe(200);
    const payload = (await list.json()) as {
      result?: { tools?: Array<{ name: string }> };
    };
    const names = (payload.result?.tools ?? []).map((t) => t.name);
    expect(names).toContain("get_chat_grounding");
    expect(names).not.toContain("run_code");
  });
});

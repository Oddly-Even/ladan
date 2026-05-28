/**
 * Drives our streamable-HTTP MCP endpoint with the canonical MCP Inspector
 * CLI (`@modelcontextprotocol/inspector --cli`), out-of-process, over a real
 * loopback socket. This is the foundation for deeper MCP-apps testing: it
 * proves the Inspector can complete the `initialize` handshake against our
 * `WebStandardStreamableHTTPServerTransport`, enumerate tools, invoke them,
 * and that bearer auth flows through end-to-end.
 *
 * Uses the `grounding` template — a single config-only tool
 * (`get_chat_grounding`) that needs no crawl, embeddings, or models.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { closeQueueConnections } from "@/lib/queue/queues";
import { startMcpRouteServer, type McpRouteServer } from "../helpers/mcp-route-server";
import { runInspector, type ToolCallResult, type ToolsListResult } from "../helpers/mcp-inspector";
import { mintApiKeyForServer } from "../helpers/api-key";
// Side-effect: register the bundled `grounding` template.
import "@/mcp-templates";

let httpServer: McpRouteServer;

const GROUNDING_PARAMS = {
  organization_name: "Sundsvalls kommun",
  language: "sv-SE",
  timezone: "Europe/Stockholm",
  extra_context: "Primär domän: sundsvall.se.",
};

function textOf(result: ToolCallResult): string {
  const block = result.content.find((b) => b.type === "text");
  if (!block?.text) throw new Error(`no text content block: ${JSON.stringify(result.content)}`);
  return block.text;
}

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

describe("MCP Inspector CLI ↔ live streamable-HTTP endpoint", () => {
  it("enumerates a server's tools via tools/list (auth_mode=none)", async () => {
    const server = await createMcpServerFromTemplate({
      slug: "inspector-grounding-list",
      name: "Inspector Grounding (list)",
      templateId: "grounding",
      parameterValues: GROUNDING_PARAMS,
      auth: { mode: "none" },
    });

    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "tools/list",
    })) as ToolsListResult;

    expect(out.tools.map((t) => t.name)).toContain("get_chat_grounding");
  });

  it("invokes a tool via tools/call and gets the configured grounding context", async () => {
    const server = await createMcpServerFromTemplate({
      slug: "inspector-grounding-call",
      name: "Inspector Grounding (call)",
      templateId: "grounding",
      parameterValues: GROUNDING_PARAMS,
      auth: { mode: "none" },
    });

    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "tools/call",
      toolName: "get_chat_grounding",
      toolArgs: {},
    })) as ToolCallResult;

    const text = textOf(out);
    expect(out.isError).not.toBe(true);
    expect(text).toContain("Sundsvalls kommun");
    expect(text).toContain("Europe/Stockholm");
    expect(text).toMatch(/\d{4}-\d{2}-\d{2}/);
  });

  it("authorizes tools/list with a bearer token (auth_mode=api_key)", async () => {
    const server = await createMcpServerFromTemplate({
      slug: "inspector-grounding-apikey",
      name: "Inspector Grounding (api_key)",
      templateId: "grounding",
      parameterValues: GROUNDING_PARAMS,
      auth: { mode: "api_key" },
    });
    const token = await mintApiKeyForServer(server.id, "inspector-test");

    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "tools/list",
      headers: { Authorization: `Bearer ${token}` },
    })) as ToolsListResult;

    expect(out.tools.map((t) => t.name)).toContain("get_chat_grounding");
  });
});

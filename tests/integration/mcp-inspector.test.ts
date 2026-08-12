/**
 * Drives our streamable-HTTP MCP endpoint with the canonical MCP Inspector
 * CLI (`@modelcontextprotocol/inspector --cli`), out-of-process, over a real
 * loopback socket. This is the foundation for deeper MCP-apps testing: it
 * proves the Inspector can complete the `initialize` handshake against our
 * `WebStandardStreamableHTTPServerTransport`, enumerate tools, invoke them,
 * and that bearer auth flows through end-to-end.
 *
 * Uses runtime channels serving `get_chat_grounding` — a config-only tool
 * built from the instance settings that needs no crawl, embeddings, or models.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { upsertInstanceSettings } from "@/lib/instance-settings/store";
import { closeQueueConnections } from "@/lib/queue/queues";
import { startMcpRouteServer, type McpRouteServer } from "../helpers/mcp-route-server";
import { runInspector, type ToolCallResult, type ToolsListResult } from "../helpers/mcp-inspector";
import { seedWorkbenchChannel } from "../helpers/seed-collection";
// Side-effect: register the bundled templates (management mount et al.).
import "@/mcp-templates";

let httpServer: McpRouteServer;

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
  await db.execute(
    sql`TRUNCATE mcp_server, service, service_channel, service_collection, api_key, api_key_collection, instance_settings RESTART IDENTITY CASCADE`,
  );
  await upsertInstanceSettings({
    instanceName: "Sundsvalls kommun",
    defaultLocale: "sv",
    timezone: "Europe/Stockholm",
    groundingExtraContext: "Primär domän: sundsvall.se.",
  });
});

describe("MCP Inspector CLI ↔ live streamable-HTTP endpoint", () => {
  it("enumerates a channel's tools via tools/list (credential_mode=none)", async () => {
    const { channel } = await seedWorkbenchChannel("inspector-grounding-list", {
      credentialMode: "none",
    });

    const out = (await runInspector({
      url: httpServer.runtimeEndpoint(channel.channelRef),
      method: "tools/list",
    })) as ToolsListResult;

    expect(out.tools.map((t) => t.name)).toContain("get_chat_grounding");
  });

  it("invokes a tool via tools/call and gets the configured grounding context", async () => {
    const { channel } = await seedWorkbenchChannel("inspector-grounding-call", {
      credentialMode: "none",
    });

    const out = (await runInspector({
      url: httpServer.runtimeEndpoint(channel.channelRef),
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

  it("authorizes tools/list with the channel's bearer (credential_mode=api_key)", async () => {
    const { channel, grant } = await seedWorkbenchChannel("inspector-grounding-apikey");

    const out = (await runInspector({
      url: httpServer.runtimeEndpoint(channel.channelRef),
      method: "tools/list",
      headers: { Authorization: `Bearer ${grant.cleartext}` },
    })) as ToolsListResult;

    expect(out.tools.map((t) => t.name)).toContain("get_chat_grounding");
  });
});

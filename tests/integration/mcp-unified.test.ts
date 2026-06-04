/**
 * Unified ("composite") MCP server over the live streamable-HTTP endpoint.
 * A unified server references existing servers ("members") and re-exposes
 * their tools under one `/mcp/{slug}`, namespaced per member (`prefix__tool`)
 * so bundles can't collide. Member tools are only shown to a caller who could
 * reach that member directly ("no escalation").
 *
 * Uses two `grounding` members — config-only tools (`get_chat_grounding`),
 * no crawl/embeddings/models — so the test exercises composition + prefixing
 * + member-access gating without backend setup.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import {
  createMcpServerFromTemplate,
  createUnifiedMcpServer,
  deleteMcpServerBySlug,
  loadMcpServerBySlug,
} from "@/lib/mcp/mcp-servers";
import { createApiKey } from "@/lib/auth/api-keys";
import { closeQueueConnections } from "@/lib/queue/queues";
import { startMcpRouteServer, type McpRouteServer } from "../helpers/mcp-route-server";
import { runInspector, type ToolCallResult, type ToolsListResult } from "../helpers/mcp-inspector";
// Side-effect: register the bundled `grounding` template.
import "@/mcp-templates";

let httpServer: McpRouteServer;

function groundingParams(org: string) {
  return {
    organization_name: org,
    language: "sv-SE",
    timezone: "Europe/Stockholm",
    extra_context: `Org: ${org}.`,
  };
}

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

describe("Unified MCP server ↔ live streamable-HTTP endpoint", () => {
  it("composes two members' tools under one endpoint with per-member prefixes", async () => {
    const alpha = await createMcpServerFromTemplate({
      slug: "u-member-alpha",
      name: "Alpha grounding",
      templateId: "grounding",
      parameterValues: groundingParams("Alpha kommun"),
      auth: { mode: "none" },
    });
    const beta = await createMcpServerFromTemplate({
      slug: "u-member-beta",
      name: "Beta grounding",
      templateId: "grounding",
      parameterValues: groundingParams("Beta kommun"),
      auth: { mode: "none" },
    });

    const unified = await createUnifiedMcpServer({
      slug: "u-hub",
      name: "Hub",
      members: [
        { serverId: alpha.id, prefix: "alpha" },
        { serverId: beta.id, prefix: "beta" },
      ],
      auth: { mode: "none" },
    });

    const out = (await runInspector({
      url: httpServer.endpoint(unified.slug),
      method: "tools/list",
    })) as ToolsListResult;

    const names = out.tools.map((t) => t.name);
    expect(names).toContain("alpha__get_chat_grounding");
    expect(names).toContain("beta__get_chat_grounding");
    // No bare (un-prefixed) member tool leaks through.
    expect(names).not.toContain("get_chat_grounding");
  });

  it("routes a tools/call on a prefixed name to the right member's config", async () => {
    const alpha = await createMcpServerFromTemplate({
      slug: "u-member-alpha",
      name: "Alpha grounding",
      templateId: "grounding",
      parameterValues: groundingParams("Alpha kommun"),
      auth: { mode: "none" },
    });
    const beta = await createMcpServerFromTemplate({
      slug: "u-member-beta",
      name: "Beta grounding",
      templateId: "grounding",
      parameterValues: groundingParams("Beta kommun"),
      auth: { mode: "none" },
    });
    const unified = await createUnifiedMcpServer({
      slug: "u-hub",
      name: "Hub",
      members: [
        { serverId: alpha.id, prefix: "alpha" },
        { serverId: beta.id, prefix: "beta" },
      ],
      auth: { mode: "none" },
    });

    const out = (await runInspector({
      url: httpServer.endpoint(unified.slug),
      method: "tools/call",
      toolName: "beta__get_chat_grounding",
      toolArgs: {},
    })) as ToolCallResult;

    expect(out.isError).not.toBe(true);
    const text = textOf(out);
    expect(text).toContain("Beta kommun");
    expect(text).not.toContain("Alpha kommun");
  });

  it("hides a member's tools from a caller not authorized for that member", async () => {
    const alpha = await createMcpServerFromTemplate({
      slug: "u-member-alpha",
      name: "Alpha grounding",
      templateId: "grounding",
      parameterValues: groundingParams("Alpha kommun"),
      auth: { mode: "api_key" },
    });
    const beta = await createMcpServerFromTemplate({
      slug: "u-member-beta",
      name: "Beta grounding",
      templateId: "grounding",
      parameterValues: groundingParams("Beta kommun"),
      auth: { mode: "api_key" },
    });
    const unified = await createUnifiedMcpServer({
      slug: "u-hub",
      name: "Hub",
      members: [
        { serverId: alpha.id, prefix: "alpha" },
        { serverId: beta.id, prefix: "beta" },
      ],
      auth: { mode: "api_key" },
    });

    // Key scoped to the hub + alpha only — beta must be hidden.
    const narrow = await createApiKey({
      name: "narrow",
      scopeKind: "restricted",
      mcpServerIds: [unified.id, alpha.id],
    });
    const narrowOut = (await runInspector({
      url: httpServer.endpoint(unified.slug),
      method: "tools/list",
      headers: { Authorization: `Bearer ${narrow.cleartext}` },
    })) as ToolsListResult;
    const narrowNames = narrowOut.tools.map((t) => t.name);
    expect(narrowNames).toContain("alpha__get_chat_grounding");
    expect(narrowNames).not.toContain("beta__get_chat_grounding");

    // Widen the key to include beta — now both appear.
    const wide = await createApiKey({
      name: "wide",
      scopeKind: "restricted",
      mcpServerIds: [unified.id, alpha.id, beta.id],
    });
    const wideOut = (await runInspector({
      url: httpServer.endpoint(unified.slug),
      method: "tools/list",
      headers: { Authorization: `Bearer ${wide.cleartext}` },
    })) as ToolsListResult;
    const wideNames = wideOut.tools.map((t) => t.name);
    expect(wideNames).toContain("alpha__get_chat_grounding");
    expect(wideNames).toContain("beta__get_chat_grounding");
  });

  it("prunes a deleted member (and its discovery pins) from gateways", async () => {
    const alpha = await createMcpServerFromTemplate({
      slug: "u-member-alpha",
      name: "Alpha grounding",
      templateId: "grounding",
      parameterValues: groundingParams("Alpha kommun"),
      auth: { mode: "none" },
    });
    const beta = await createMcpServerFromTemplate({
      slug: "u-member-beta",
      name: "Beta grounding",
      templateId: "grounding",
      parameterValues: groundingParams("Beta kommun"),
      auth: { mode: "none" },
    });
    await createUnifiedMcpServer({
      slug: "u-hub",
      name: "Hub",
      members: [
        { serverId: alpha.id, prefix: "alpha" },
        { serverId: beta.id, prefix: "beta" },
      ],
      discoveryConfig: {
        enabled: true,
        mode: "discovery",
        pinned: ["alpha__get_chat_grounding", "beta__get_chat_grounding"],
      },
      auth: { mode: "none" },
    });

    await deleteMcpServerBySlug("u-member-beta");

    const hub = await loadMcpServerBySlug("u-hub");
    // The deleted member is gone, alpha survives — no dangling ref left behind.
    expect(hub?.members).toEqual([{ serverId: alpha.id, prefix: "alpha" }]);
    // Pins under the removed member's prefix are pruned; alpha's pin stays.
    expect(hub?.discoveryConfig?.pinned).toEqual(["alpha__get_chat_grounding"]);
  });
});

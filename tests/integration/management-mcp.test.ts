/**
 * Management MCP server — authorization, destructive-confirmation, and the
 * discovery surface.
 *
 * Two vehicles:
 *   - the in-memory playground client (`connectPlaygroundMcpClient`) drives the
 *     real tool builders + command path one session at a time, so it can chain
 *     load→call and supply an operator actor + an elicitation handler. Used for
 *     authz + confirm behaviour.
 *   - the MCP Inspector over real HTTP asserts the wire discovery surface
 *     (search_tools / load_tools + pinned tools, the rest hidden).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createMcpServerFromTemplate } from "@/lib/mcp/mcp-servers";
import { connectPlaygroundMcpClient } from "@/lib/mcp/tools/playground-mcp-client";
import { MANAGEMENT_OPS } from "@/lib/mcp/tools/management/registry";
import { closeQueueConnections } from "@/lib/queue/queues";
import { mintApiKeyForServer, mintGlobalApiKey } from "../helpers/api-key";
import { startMcpRouteServer, type McpRouteServer } from "../helpers/mcp-route-server";
import { runInspector, type ToolsListResult } from "../helpers/mcp-inspector";
import "@/mcp-templates";

let httpServer: McpRouteServer;

beforeAll(async () => {
  httpServer = await startMcpRouteServer();
});

afterAll(async () => {
  await httpServer.close();
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE mcp_server RESTART IDENTITY CASCADE`);
});

async function managementServer(slug: string) {
  return createMcpServerFromTemplate({
    slug,
    name: `Management ${slug}`,
    templateId: "management",
    parameterValues: {},
    auth: { mode: "api_key" },
  });
}

type ToolResult = {
  isError?: boolean;
  content?: Array<{ type: string; text?: string }>;
  structuredContent?: { result?: unknown };
};

function toolText(result: ToolResult): string {
  return result.content?.find((c) => c.type === "text")?.text ?? "";
}

const ADMIN = { userId: "test-admin", role: "admin" as const };

describe("management registry invariants", () => {
  it("tool names are unique and MCP-name-safe", () => {
    const names = MANAGEMENT_OPS.map((o) => o.name);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(name).toMatch(/^[a-z0-9_]{1,128}$/);
  });

  it("every destructive op declares a confirm summary", () => {
    for (const op of MANAGEMENT_OPS) {
      if (op.destructive) expect(typeof op.confirmSummary).toBe("function");
    }
  });
});

describe("management bearer gate (HTTP)", () => {
  function initializeRequest(endpoint: string, bearer: string) {
    return fetch(endpoint, {
      method: "POST",
      headers: {
        authorization: `Bearer ${bearer}`,
        "content-type": "application/json",
        accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "gate-test", version: "1.0.0" },
        },
      }),
    });
  }

  it("any mcp-surface bearer authenticates — the control plane is gated by the capability, not auth", async () => {
    const server = await managementServer("mgmt-global-gate");
    // Auth succeeds for an unscoped grant (there is no server axis)…
    const unscopedBearer = await mintGlobalApiKey();
    const unscoped = await initializeRequest(
      httpServer.endpoint("mgmt-global-gate"),
      unscopedBearer,
    );
    expect(unscoped.status).toBe(200);
    // …and for a capability-carrying one. What differs is the TOOL surface:
    // see "a grant without the explicit management capability reaches no
    // management tools" below.
    const managementBearer = await mintApiKeyForServer(server.id, undefined, {
      capabilities: ["management"],
    });
    const allowed = await initializeRequest(
      httpServer.endpoint("mgmt-global-gate"),
      managementBearer,
    );
    expect(allowed.status).toBe(200);
  });
});

describe("management authorization (in-memory)", () => {
  it("denies when there is no actor", async () => {
    await managementServer("mgmt-noactor");
    const conn = await connectPlaygroundMcpClient({ serverSlug: "mgmt-noactor", flatten: true });
    try {
      const res = (await conn.client.callTool({
        name: "list_collections",
        arguments: {},
      })) as ToolResult;
      expect(res.isError).toBe(true);
      expect(toolText(res)).toMatch(/forbidden/i);
    } finally {
      await conn.close();
    }
  });

  it("enforces the operator's RBAC role", async () => {
    await managementServer("mgmt-rbac");
    const conn = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-rbac",
      flatten: true,
      operator: { userId: "v1", role: "viewer" },
    });
    try {
      // viewer may read collections (the corpus may be non-empty from other
      // tests in the shared DB — the point is that read is allowed, not denied).
      const ok = (await conn.client.callTool({
        name: "list_collections",
        arguments: {},
      })) as ToolResult;
      expect(ok.isError).not.toBe(true);
      expect(Array.isArray(ok.structuredContent?.result)).toBe(true);
      // …but not manage MCP servers.
      const denied = (await conn.client.callTool({
        name: "list_mcp_servers",
        arguments: {},
      })) as ToolResult;
      expect(denied.isError).toBe(true);
      expect(toolText(denied)).toMatch(/forbidden/i);
    } finally {
      await conn.close();
    }
  });

  it("denies completion endpoint management to a viewer", async () => {
    await managementServer("mgmt-ce-viewer");
    const conn = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-ce-viewer",
      flatten: true,
      operator: { userId: "v2", role: "viewer" },
    });
    try {
      const denied = (await conn.client.callTool({
        name: "list_completion_endpoints",
        arguments: {},
      })) as ToolResult;
      expect(denied.isError).toBe(true);
      expect(toolText(denied)).toMatch(/forbidden/i);
    } finally {
      await conn.close();
    }
  });
});

describe("management destructive confirmation (in-memory)", () => {
  it("asks for confirmation when no elicitation is available", async () => {
    await managementServer("mgmt-confirm-1");
    const conn = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-confirm-1",
      flatten: true,
      operator: ADMIN,
    });
    try {
      const res = (await conn.client.callTool({
        name: "delete_collection",
        arguments: { slug: "ghost" },
      })) as ToolResult;
      expect(toolText(res)).toContain("confirm: true");
    } finally {
      await conn.close();
    }
  });

  it("proceeds on an accepted elicitation, cancels on a declined one", async () => {
    await managementServer("mgmt-confirm-2");

    const accepted = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-confirm-2",
      flatten: true,
      operator: ADMIN,
      onElicit: async () => ({ action: "accept", content: { choice: "confirm" } }),
    });
    try {
      const res = (await accepted.client.callTool({
        name: "delete_collection",
        arguments: { slug: "ghost" },
      })) as ToolResult;
      // The command ran against a non-existent slug → found: false.
      expect(res.structuredContent?.result).toMatchObject({ found: false });
    } finally {
      await accepted.close();
    }

    const cancelled = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-confirm-2",
      flatten: true,
      operator: ADMIN,
      onElicit: async () => ({ action: "accept", content: { choice: "cancel" } }),
    });
    try {
      const res = (await cancelled.client.callTool({
        name: "delete_collection",
        arguments: { slug: "ghost" },
      })) as ToolResult;
      expect(toolText(res)).toMatch(/cancelled/i);
    } finally {
      await cancelled.close();
    }
  });

  it("skips the prompt when confirm: true is supplied", async () => {
    await managementServer("mgmt-confirm-3");
    const conn = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-confirm-3",
      flatten: true,
      operator: ADMIN,
    });
    try {
      const res = (await conn.client.callTool({
        name: "delete_collection",
        arguments: { slug: "ghost", confirm: true },
      })) as ToolResult;
      expect(res.structuredContent?.result).toMatchObject({ found: false });
    } finally {
      await conn.close();
    }
  });
});

describe("declarative config ops (in-memory)", () => {
  const cfgSpec = (label: string, modelName: string) => ({
    version: 1,
    providerCredentials: [{ kind: "openai", label, apiKeyRef: { from: "literal", value: "sk-x" } }],
    embeddingModels: [{ provider: { kind: "openai", label }, name: "e", modelName, dim: 1536 }],
  });

  it("plan_config previews creates without writing", async () => {
    await managementServer("mgmt-cfg-plan");
    const conn = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-cfg-plan",
      flatten: true,
      operator: ADMIN,
    });
    try {
      const res = (await conn.client.callTool({
        name: "plan_config",
        arguments: { spec: cfgSpec("cfg-plan-test", "cfg-plan-embed") },
      })) as ToolResult;
      const planResult = res.structuredContent?.result as {
        errors: string[];
        actions: Array<{ type: string; key: string; action: string }>;
      };
      expect(planResult.errors).toEqual([]);
      expect(planResult.actions).toContainEqual(
        expect.objectContaining({
          type: "providerCredentials",
          key: "openai cfg-plan-test",
          action: "create",
        }),
      );
    } finally {
      await conn.close();
    }
  });

  it("apply_config is gated by the destructive confirm, then applies", async () => {
    await managementServer("mgmt-cfg-apply");

    const gated = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-cfg-apply",
      flatten: true,
      operator: ADMIN,
    });
    try {
      const res = (await gated.client.callTool({
        name: "apply_config",
        arguments: { spec: cfgSpec("cfg-apply-test", "cfg-apply-embed") },
      })) as ToolResult;
      expect(toolText(res)).toContain("confirm: true");
    } finally {
      await gated.close();
    }

    const confirmed = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-cfg-apply",
      flatten: true,
      operator: ADMIN,
    });
    try {
      const res = (await confirmed.client.callTool({
        name: "apply_config",
        arguments: { spec: cfgSpec("cfg-apply-test", "cfg-apply-embed"), confirm: true },
      })) as ToolResult;
      expect(res.structuredContent?.result).toMatchObject({ applied: true });
    } finally {
      await confirmed.close();
    }
  });

  it("export_config returns a versioned spec", async () => {
    await managementServer("mgmt-cfg-export");
    const conn = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-cfg-export",
      flatten: true,
      operator: ADMIN,
    });
    try {
      const res = (await conn.client.callTool({
        name: "export_config",
        arguments: {},
      })) as ToolResult;
      expect(res.structuredContent?.result).toMatchObject({ version: 1 });
    } finally {
      await conn.close();
    }
  });
});

describe("management discovery (over the wire)", () => {
  it("tools/list shows only the meta-tools + pinned; the rest are hidden", async () => {
    const server = await managementServer("mgmt-discovery");
    const token = await mintApiKeyForServer(server.id, undefined, {
      capabilities: ["management"],
    });
    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "tools/list",
      headers: { Authorization: `Bearer ${token}` },
    })) as ToolsListResult;
    const names = out.tools.map((t) => t.name);
    expect(names).toContain("search_tools");
    expect(names).toContain("load_tools");
    expect(names).toContain("list_collections");
    expect(names).toContain("list_mcp_servers");
    // A non-pinned tool stays hidden until load_tools activates it.
    expect(names).not.toContain("create_collection");
  });

  it("a grant without the explicit management capability reaches no management tools", async () => {
    const server = await managementServer("mgmt-nocap");
    // Unscoped (null capabilities) — covers every implicit bundle, never management.
    const token = await mintApiKeyForServer(server.id);
    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "tools/list",
      headers: { Authorization: `Bearer ${token}` },
    })) as ToolsListResult;
    const names = out.tools.map((t) => t.name);
    expect(names).not.toContain("list_collections");
    expect(names).not.toContain("create_collection");
  });
});

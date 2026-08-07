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
  // `eneo_connection` too: the connection-lifecycle case below creates a row
  // guarded by unique indexes on both label and host, and only deletes it on
  // the happy path. Without this, a transient first failure leaves the row
  // behind and every RETRY then fails deterministically on the constraint —
  // which reads as a hard failure rather than the flake it is.
  await db.execute(sql`TRUNCATE mcp_server, eneo_connection RESTART IDENTITY CASCADE`);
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
    const conn = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-noactor",
      exposure: ["flat"],
    });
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
      exposure: ["flat"],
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
});

describe("management destructive confirmation (in-memory)", () => {
  it("asks for confirmation when no elicitation is available", async () => {
    await managementServer("mgmt-confirm-1");
    const conn = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-confirm-1",
      exposure: ["flat"],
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
      exposure: ["flat"],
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
      exposure: ["flat"],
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
      exposure: ["flat"],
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

describe("management strict confirm mode (in-memory)", () => {
  it("a non-destructive mutation elicits a confirmation and runs only on accept", async () => {
    await managementServer("mgmt-strict-1");

    const prompts: string[] = [];
    const accepted = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-strict-1",
      exposure: ["flat"],
      operator: ADMIN,
      confirmMutations: true,
      // Pin the locale so the confirm-note wording is deterministic (the elicitation
      // chrome is localized via ctx.locale; the deployment default is sv).
      locale: "en",
      onElicit: async (params) => {
        prompts.push(params.message ?? "");
        return { action: "accept", content: { choice: "confirm" } };
      },
    });
    try {
      const res = (await accepted.client.callTool({
        name: "update_collection",
        arguments: { slug: "ghost", name: "Renamed" },
      })) as ToolResult;
      // The confirm fired with the non-destructive wording…
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain("Confirm to apply this change.");
      // …and the command actually ran post-confirm (ghost slug → not-found error).
      expect(res.isError).toBe(true);
      expect(toolText(res)).toMatch(/not found/i);
    } finally {
      await accepted.close();
    }

    const declined = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-strict-1",
      exposure: ["flat"],
      operator: ADMIN,
      confirmMutations: true,
      onElicit: async () => ({ action: "accept", content: { choice: "cancel" } }),
    });
    try {
      const res = (await declined.client.callTool({
        name: "update_collection",
        arguments: { slug: "ghost", name: "Renamed" },
      })) as ToolResult;
      expect(toolText(res)).toMatch(/cancelled/i);
    } finally {
      await declined.close();
    }
  });

  it("ignores a model-supplied confirm: true — the operator still decides", async () => {
    await managementServer("mgmt-strict-2");
    let elicited = 0;
    const conn = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-strict-2",
      exposure: ["flat"],
      operator: ADMIN,
      confirmMutations: true,
      onElicit: async () => {
        elicited += 1;
        return { action: "accept", content: { choice: "cancel" } };
      },
    });
    try {
      const res = (await conn.client.callTool({
        name: "delete_collection",
        arguments: { slug: "ghost", confirm: true },
      })) as ToolResult;
      expect(elicited).toBe(1);
      expect(toolText(res)).toMatch(/cancelled/i);
    } finally {
      await conn.close();
    }
  });

  it("read-only ops never elicit", async () => {
    await managementServer("mgmt-strict-3");
    const conn = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-strict-3",
      exposure: ["flat"],
      operator: ADMIN,
      confirmMutations: true,
      onElicit: async () => {
        throw new Error("read op must not elicit");
      },
    });
    try {
      const res = (await conn.client.callTool({
        name: "list_collections",
        arguments: {},
      })) as ToolResult;
      expect(res.isError).not.toBe(true);
    } finally {
      await conn.close();
    }
  });

  it("degrades to the confirm-arg message when the client can't elicit", async () => {
    await managementServer("mgmt-strict-4");
    const conn = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-strict-4",
      exposure: ["flat"],
      operator: ADMIN,
      confirmMutations: true,
    });
    try {
      const res = (await conn.client.callTool({
        name: "update_collection",
        arguments: { slug: "ghost", name: "Renamed" },
      })) as ToolResult;
      expect(toolText(res)).toContain("This change requires confirmation");
      expect(toolText(res)).toContain("confirm: true");
    } finally {
      await conn.close();
    }
  });

  it("hides the confirm bypass field from strict tool schemas", async () => {
    await managementServer("mgmt-strict-5");

    const strict = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-strict-5",
      exposure: ["flat"],
      operator: ADMIN,
      confirmMutations: true,
    });
    try {
      const { tools } = await strict.client.listTools();
      const del = tools.find((t) => t.name === "delete_collection");
      expect(del).toBeDefined();
      expect(Object.keys(del!.inputSchema.properties ?? {})).not.toContain("confirm");
    } finally {
      await strict.close();
    }

    const normal = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-strict-5",
      exposure: ["flat"],
      operator: ADMIN,
    });
    try {
      const { tools } = await normal.client.listTools();
      const del = tools.find((t) => t.name === "delete_collection");
      expect(Object.keys(del!.inputSchema.properties ?? {})).toContain("confirm");
    } finally {
      await normal.close();
    }
  });
});

/**
 * Stand in for the Eneo instance the connection commands probe before storing a
 * credential. Only `/api/v1/spaces/` is answered; everything else falls through
 * to the real fetch so nothing else in the test is affected. Returns a restore fn.
 */
function stubEneoSpaces(status: number, body: unknown): () => void {
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.startsWith("https://eneo.example.test/api/v1/spaces/")) {
      return new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    }
    return real(input, init);
  }) as typeof fetch;
  return () => {
    globalThis.fetch = real;
  };
}

describe("management registry additions (in-memory, DB-only)", () => {
  it("eneo connection lifecycle: create → list → delete", async () => {
    await managementServer("mgmt-eneo-crud");
    const conn = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-eneo-crud",
      exposure: ["flat"],
      operator: ADMIN,
    });
    // Create validates the credential against the live instance first, so the
    // happy path needs an instance that accepts it.
    const restore = stubEneoSpaces(200, [{ id: "space-1", name: "Test space" }]);
    try {
      const created = (await conn.client.callTool({
        name: "create_eneo_connection",
        arguments: {
          label: "Test Eneo",
          baseUrl: "https://eneo.example.test",
          serviceKey: "sk-test-secret",
        },
      })) as ToolResult;
      expect(created.isError).not.toBe(true);
      const row = created.structuredContent?.result as { id: string; label: string };
      expect(row.label).toBe("Test Eneo");
      // The service key is write-only — it must never come back.
      expect(JSON.stringify(created.structuredContent)).not.toContain("sk-test-secret");

      const listed = (await conn.client.callTool({
        name: "list_eneo_connections",
        arguments: {},
      })) as ToolResult;
      const rows = listed.structuredContent?.result as Array<{ id: string }>;
      expect(rows.some((r) => r.id === row.id)).toBe(true);

      const deleted = (await conn.client.callTool({
        name: "delete_eneo_connection",
        arguments: { id: row.id, confirm: true },
      })) as ToolResult;
      expect(deleted.isError).not.toBe(true);
    } finally {
      restore();
      await conn.close();
    }
  });

  // The credential the operator would otherwise only discover was wrong when a
  // publish 401s: a key Eneo refuses must not reach the database at all.
  it("refuses to store an Eneo credential the instance rejects", async () => {
    await managementServer("mgmt-eneo-reject");
    const conn = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-eneo-reject",
      exposure: ["flat"],
      operator: ADMIN,
    });
    const restore = stubEneoSpaces(401, { detail: "Invalid API key" });
    try {
      const created = (await conn.client.callTool({
        name: "create_eneo_connection",
        arguments: {
          label: "Bad key",
          baseUrl: "https://eneo.example.test",
          serviceKey: "sk-wrong",
        },
      })) as ToolResult;
      expect(created.isError).toBe(true);

      const listed = (await conn.client.callTool({
        name: "list_eneo_connections",
        arguments: {},
      })) as ToolResult;
      expect(listed.structuredContent?.result).toEqual([]);
    } finally {
      restore();
      await conn.close();
    }
  });

  it("template + tag ops are wired through to their commands", async () => {
    await managementServer("mgmt-new-ops");
    const conn = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-new-ops",
      exposure: ["flat"],
      operator: ADMIN,
    });
    try {
      // Ghost targets: an error from the COMMAND (not "unknown tool" / authz)
      // proves the registry entry parses args and reaches the command layer.
      const tags = (await conn.client.callTool({
        name: "set_collection_tags",
        arguments: { slug: "ghost", tags: [{ key: "skola", label: "Skola" }] },
      })) as ToolResult;
      expect(tags.isError).toBe(true);
      expect(toolText(tags)).toMatch(/not found/i);

      const params = (await conn.client.callTool({
        name: "update_server_parameters",
        arguments: { slug: "ghost", parameterValues: {} },
      })) as ToolResult;
      expect(params.isError).toBe(true);
      expect(toolText(params)).toMatch(/not found/i);

      const progress = (await conn.client.callTool({
        name: "get_api_key_data_sources",
        arguments: { id: "00000000-0000-0000-0000-000000000000" },
      })) as ToolResult;
      // No restriction rows for a nonexistent key — empty list, not an error.
      expect(progress.isError).not.toBe(true);
      expect(progress.structuredContent?.result).toEqual([]);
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

describe("management result presentation and localized titles", () => {
  it("renders record lists as markdown tables with humanized timestamps; raw data stays structured", async () => {
    await managementServer("mgmt-present");
    const { createCollection } = await import("@/lib/providers/collections");
    const { createProviderCredential } = await import("@/lib/providers/credentials");
    const { createEmbeddingModel } = await import("@/lib/providers/embedding-models");
    const cred = await createProviderCredential({
      kind: "openai",
      label: "Present test",
      apiKey: "sk-test-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "Present embedding model",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: 1536,
    });
    await createCollection({ slug: "present-a", name: "Present A", embeddingModelId: model.id });

    const conn = await connectPlaygroundMcpClient({
      serverSlug: "mgmt-present",
      exposure: ["flat"],
      operator: { userId: "p1", role: "admin" },
    });
    try {
      const res = (await conn.client.callTool({
        name: "list_collections",
        arguments: {},
      })) as ToolResult;
      expect(res.isError).not.toBe(true);
      const text = toolText(res);
      // Markdown table, not a JSON dump: header row + informative columns first.
      expect(text).toMatch(/\| name \|/);
      expect(text).toContain("Present A");
      expect(text).not.toContain('"slug":');
      // ISO timestamps humanize to minute precision in the text view…
      expect(text).not.toMatch(/\d{2}:\d{2}:\d{2}\.\d{3}Z/);
      // …while the structured channel keeps the raw rows.
      const rows = res.structuredContent?.result as Array<{ slug: string }>;
      expect(rows.some((r) => r.slug === "present-a")).toBe(true);
    } finally {
      await conn.close();
    }
  });

  it("tools/list carries Swedish titles on a sv-locale deployment (the default)", async () => {
    const server = await managementServer("mgmt-titles");
    const token = await mintApiKeyForServer(server.id, undefined, {
      capabilities: ["management"],
    });
    const out = (await runInspector({
      url: httpServer.endpoint(server.slug),
      method: "tools/list",
      headers: { Authorization: `Bearer ${token}` },
    })) as ToolsListResult;
    const pinned = out.tools.find((t) => t.name === "list_collections");
    expect(pinned?.title).toBe("Lista kunskapsytor");
  });
});

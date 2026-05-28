/**
 * `POST /api/collections` auto-spawns a paired `knowledge` MCP server in
 * the same transaction. Verifies:
 *
 *   1. Service-layer happy path — `createCollectionWithPairedMcp` returns
 *      a working bearer + endpoint URL.
 *   2. The bearer verifies via `resolveMcpServerByBearer` and unlocks the
 *      `/mcp/{slug}` surface — `tools/list` exposes `search_knowledge`.
 *   3. Transactional rollback — if MCP provisioning fails (slug clash on a
 *      pre-existing MCP server), the collection insert rolls back.
 *   4. Cascade delete — `deleteCollectionBySlug` removes BOTH the
 *      collection AND the paired MCP server.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { collection, mcpServer } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import {
  createCollectionWithOptionalMcp,
  createCollectionWithPairedMcp,
  deleteCollectionBySlug,
} from "@/lib/providers/collections";
import { createMcpServer } from "@/lib/mcp/mcp-servers";
import { apiKeyHasAccessToMcp, createApiKey, resolveApiKey } from "@/lib/auth/api-keys";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the bundled `knowledge` template.
import "@/mcp-templates";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_mcp_server, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function makeEmbeddingModel() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Paired MCP test",
    apiKey: "sk-test-XXXX",
  });
  return createEmbeddingModel({
    name: "Test embedding model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
}

async function connectedClientFor(mcpServerId: string, mcpServerSlug: string) {
  const server = await createMcpServerInstance({
    mcpServerId,
    ctx: {
      mcpServerId,
      mcpServerSlug,
      publicBaseUrl: "http://localhost:3001",
      caller: null,
    },
    searchDeps: {
      embedQuery: async (_collectionId: string, q: string) => {
        const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
        const first = out.embeddings[0];
        if (!first) throw new Error("no embedding");
        return first;
      },
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return client;
}

describe("POST /api/collections paired MCP provisioning", () => {
  it("defaults to externallyManaged=false; the flag propagates from collection to paired MCP", async () => {
    const model = await makeEmbeddingModel();
    const opOwned = await createCollectionWithPairedMcp({
      slug: "operator-owned",
      name: "Operator owned",
      embeddingModelId: model.id,
      // externallyManaged omitted → defaults to false
    });
    expect(opOwned.collection.externallyManaged).toBe(false);
    expect(opOwned.mcpServer.externallyManaged).toBe(false);

    const ext = await createCollectionWithPairedMcp({
      slug: "externally-provisioned",
      name: "Externally provisioned",
      embeddingModelId: model.id,
      externallyManaged: true,
    });
    expect(ext.collection.externallyManaged).toBe(true);
    expect(ext.mcpServer.externallyManaged).toBe(true);
  });

  it("creates an api_key-mode MCP whose endpoint exposes search_knowledge when granted", async () => {
    const model = await makeEmbeddingModel();
    const result = await createCollectionWithPairedMcp({
      slug: "handbook",
      name: "Handbook",
      embeddingModelId: model.id,
    });

    expect(result.collection.slug).toBe("handbook");
    expect(result.mcpServer.slug).toBe("handbook");
    expect(result.mcpServer.templateId).toBe("knowledge");
    expect(result.mcpServer.authMode).toBe("api_key");
    expect(result.mcpServer.mcpEndpoint).toMatch(/\/mcp\/handbook$/);

    // Grant access by minting a restricted api_key for this server.
    const key = await createApiKey({
      name: "handbook access",
      scopeKind: "restricted",
      mcpServerIds: [result.mcpServer.id],
    });
    expect(key.cleartext).toMatch(/^[A-Za-z0-9_-]+$/);

    const resolved = await resolveApiKey(key.cleartext);
    expect(resolved?.apiKeyId).toBe(key.id);
    expect(await apiKeyHasAccessToMcp(key.id, result.mcpServer.id)).toBe(true);

    // Wrong bearer is rejected.
    expect(await resolveApiKey("definitely-wrong-bearer-string-padding")).toBeNull();

    // tools/list exposes search_knowledge.
    const client = await connectedClientFor(result.mcpServer.id, result.mcpServer.slug);
    const tools = await client.listTools();
    expect(tools.tools.map((t) => t.name)).toContain("search_knowledge");
  });

  it("operator create can leave a collection private", async () => {
    const model = await makeEmbeddingModel();
    const result = await createCollectionWithOptionalMcp({
      slug: "private-space",
      name: "Private space",
      embeddingModelId: model.id,
      mcpExposure: { enabled: false },
    });

    expect(result.collection.slug).toBe("private-space");
    expect(result.mcpServer).toBeNull();

    const mcpRows = await db.select().from(mcpServer).where(eq(mcpServer.slug, "private-space"));
    expect(mcpRows.length).toBe(0);
  });

  it("operator create can provision a custom paired knowledge MCP", async () => {
    const model = await makeEmbeddingModel();
    const result = await createCollectionWithOptionalMcp({
      slug: "permits",
      name: "Permits",
      embeddingModelId: model.id,
      mcpExposure: {
        enabled: true,
        slug: "permits-knowledge",
        name: "Permits MCP endpoint",
        auth: { mode: "none" },
      },
    });

    expect(result.collection.slug).toBe("permits");
    expect(result.mcpServer?.slug).toBe("permits-knowledge");
    expect(result.mcpServer?.name).toBe("Permits MCP endpoint");
    expect(result.mcpServer?.templateId).toBe("knowledge");
    expect(result.mcpServer?.authMode).toBe("none");
    expect(result.mcpServer?.parameterValues).toEqual({ collections: ["permits"] });
  });

  it("rolls back the collection insert when MCP provisioning fails (slug already used by a legacy MCP)", async () => {
    const model = await makeEmbeddingModel();

    // Pre-seed an MCP server with the slug we'll try to use.
    await createMcpServer({ slug: "clash", name: "Existing MCP" });

    await expect(
      createCollectionWithPairedMcp({
        slug: "clash",
        name: "Will fail",
        embeddingModelId: model.id,
      }),
    ).rejects.toThrow();

    // Collection insert must have rolled back — no orphan row.
    const rows = await db.select().from(collection).where(eq(collection.slug, "clash"));
    expect(rows.length).toBe(0);
  });

  it("DELETE /api/collections cascade — paired MCP server is removed", async () => {
    const model = await makeEmbeddingModel();
    const result = await createCollectionWithPairedMcp({
      slug: "to-delete",
      name: "Doomed",
      embeddingModelId: model.id,
    });

    const deletedId = await deleteCollectionBySlug("to-delete");
    expect(deletedId).toBe(result.collection.id);

    // Paired MCP gone.
    const mcpRows = await db.select().from(mcpServer).where(eq(mcpServer.slug, "to-delete"));
    expect(mcpRows.length).toBe(0);

    // Any api_key with this mcp_server in scope had its join row cascaded
    // out by ON DELETE CASCADE on api_key_mcp_server, so an attempt to
    // re-resolve against the deleted server would have nothing to match.
  });

  it("cascade is idempotent when the paired MCP is already gone (legacy collection path)", async () => {
    const model = await makeEmbeddingModel();
    const result = await createCollectionWithPairedMcp({
      slug: "legacy",
      name: "Legacy",
      embeddingModelId: model.id,
    });
    // Remove the paired MCP behind the service layer's back.
    await db.delete(mcpServer).where(eq(mcpServer.slug, "legacy"));

    const deletedId = await deleteCollectionBySlug("legacy");
    expect(deletedId).toBe(result.collection.id);
  });
});

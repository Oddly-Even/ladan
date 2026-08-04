/**
 * Creating a Collection mints its **paired knowledge MCP endpoint** — a plain
 * template-backed server (template `knowledge`) scoped to exactly that
 * collection, recorded on `collection.paired_mcp_server_id`. Verifies:
 *
 *   1. `createCollectionWithPairedMcp` returns the paired endpoint
 *      (`templateId='knowledge'`, api_key mode, `knowledge-<slug>` slug, the
 *      collection's slug in `parameterValues.collections`), with
 *      `externallyManaged` inherited from the collection.
 *   2. The endpoint's `/mcp` surface exposes `search_knowledge` over the
 *      collection, and an mcp-surface api_key bearer resolves for it.
 *   3. Every collection gets its OWN endpoint — no sharing, even on one model.
 *   4. Deleting a collection deletes its paired endpoint in the same
 *      transaction; other collections' endpoints survive.
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { collection, mcpServer } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollectionWithPairedMcp, deleteCollectionBySlug } from "@/lib/providers/collections";
import { createApiKey, resolveApiKey } from "@/lib/auth/api-keys";
import { createMcpServerInstance } from "@/lib/mcp/server";
import { closeQueueConnections } from "@/lib/queue/queues";
// Side-effect: register the bundled templates.
import "@/mcp-templates";

import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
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
    ctx: { mcpServerId, mcpServerSlug, publicBaseUrl: "http://localhost:3001", caller: null },
    toolDeps: {
      searchDeps: {
        embedQuery: async (_collectionId: string, q: string) => {
          const out = await deterministicEmbedder(DIM).doEmbed({ values: [q] });
          const first = out.embeddings[0];
          if (!first) throw new Error("no embedding");
          return first;
        },
      },
    },
  });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(clientTransport);
  return client;
}

describe("collection create → paired knowledge MCP endpoint", () => {
  it("mints a knowledge endpoint scoped to the collection; externallyManaged is inherited", async () => {
    const model = await makeEmbeddingModel();
    const result = await createCollectionWithPairedMcp({
      slug: "handbook",
      name: "Handbook",
      embeddingModelId: model.id,
      externallyManaged: true,
    });

    expect(result.collection.externallyManaged).toBe(true);
    expect(result.collection.pairedMcpServerId).toBe(result.mcpServer.id);
    expect(result.mcpServer.templateId).toBe("knowledge");
    expect(result.mcpServer.parameterValues.collections).toEqual(["handbook"]);
    expect(result.mcpServer.authMode).toBe("api_key");
    // The 1:1 pairing inherits the collection's lifecycle hint.
    expect(result.mcpServer.externallyManaged).toBe(true);
    expect(result.mcpServer.slug).toBe("knowledge-handbook");
    expect(result.mcpServer.mcpEndpoint).toContain(`/mcp/${result.mcpServer.slug}`);
  });

  it("the endpoint exposes search_knowledge and resolves an mcp-surface api_key bearer", async () => {
    const model = await makeEmbeddingModel();
    const result = await createCollectionWithPairedMcp({
      slug: "handbook",
      name: "Handbook",
      embeddingModelId: model.id,
    });

    const key = await createApiKey({
      name: "handbook access",
      surfaces: ["mcp"],
    });
    const resolved = await resolveApiKey(key.cleartext);
    expect(resolved?.apiKeyId).toBe(key.id);
    expect(resolved?.surfaces).toEqual(["mcp"]);
    expect(await resolveApiKey("definitely-wrong-bearer-string-padding")).toBeNull();

    const client = await connectedClientFor(result.mcpServer.id, result.mcpServer.slug);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("search_knowledge");
  });

  it("every collection gets its own endpoint, even on a shared model", async () => {
    const model = await makeEmbeddingModel();
    const a = await createCollectionWithPairedMcp({
      slug: "a",
      name: "A",
      embeddingModelId: model.id,
    });
    const b = await createCollectionWithPairedMcp({
      slug: "b",
      name: "B",
      embeddingModelId: model.id,
    });
    expect(b.mcpServer.id).not.toBe(a.mcpServer.id);
    expect(a.mcpServer.slug).toBe("knowledge-a");
    expect(b.mcpServer.slug).toBe("knowledge-b");
    const rows = await db.select().from(mcpServer).where(eq(mcpServer.templateId, "knowledge"));
    expect(rows.length).toBe(2);
  });

  it("a slug collision gets a numeric suffix", async () => {
    const model = await makeEmbeddingModel();
    // Occupy the knowledge-clash slug with an unrelated collection's endpoint name.
    await createCollectionWithPairedMcp({
      slug: "clash",
      name: "First",
      embeddingModelId: model.id,
    });
    // Free the collection but keep its endpoint by re-pointing: simplest
    // collision source is another collection whose paired slug derives the same.
    const [taken] = await db.select().from(mcpServer).where(eq(mcpServer.slug, "knowledge-clash"));
    expect(taken).toBeDefined();
    // A second collection can't reuse the slug "clash" (collection.slug is
    // unique), so simulate the collision directly: rename the row's slug owner
    // away and create a fresh collection deriving the same endpoint slug.
    await db
      .update(collection)
      .set({ pairedMcpServerId: null })
      .where(eq(collection.slug, "clash"));
    await db.delete(collection).where(eq(collection.slug, "clash"));
    const second = await createCollectionWithPairedMcp({
      slug: "clash",
      name: "Second",
      embeddingModelId: model.id,
    });
    expect(second.mcpServer.slug).toBe("knowledge-clash-2");
  });

  it("deleting a collection deletes its paired endpoint; others survive", async () => {
    const model = await makeEmbeddingModel();
    const keep = await createCollectionWithPairedMcp({
      slug: "keep",
      name: "Keep",
      embeddingModelId: model.id,
    });
    const drop = await createCollectionWithPairedMcp({
      slug: "drop",
      name: "Drop",
      embeddingModelId: model.id,
    });

    const deletedId = await deleteCollectionBySlug("drop");
    expect(deletedId).not.toBeNull();

    const dropped = await db.select().from(mcpServer).where(eq(mcpServer.id, drop.mcpServer.id));
    expect(dropped.length).toBe(0);
    const kept = await db.select().from(mcpServer).where(eq(mcpServer.id, keep.mcpServer.id));
    expect(kept.length).toBe(1);
  });
});

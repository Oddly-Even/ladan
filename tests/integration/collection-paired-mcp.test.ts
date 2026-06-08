/**
 * Creating a Collection ensures the **universal MCP endpoint** for its embedding
 * model (one per model × auth-mode), which the collection joins implicitly by
 * sharing the model. Verifies:
 *
 *   1. `createCollectionWithPairedMcp` returns the universal endpoint
 *      (`kind='universal'`, api_key mode, deterministic `universal-<seq>` slug),
 *      and its `externallyManaged` flag is independent of the collection's.
 *   2. The endpoint's `/mcp` surface exposes `search_knowledge` over the model's
 *      collections, and a restricted api_key granting it works on the wire.
 *   3. Collections sharing a model reuse the *same* endpoint (idempotent upsert).
 *   4. `createCollectionWithOptionalMcp({enabled:false})` ensures no endpoint;
 *      `{enabled:true, auth:'none'}` carries the auth mode onto the endpoint.
 *   5. Deleting a collection leaves the shared endpoint intact (no per-collection
 *      server to cascade — membership is dynamic).
 */
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql, and, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { mcpServer } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import {
  createCollectionWithOptionalMcp,
  createCollectionWithPairedMcp,
  deleteCollectionBySlug,
} from "@/lib/providers/collections";
import { apiKeyHasAccessToMcp, createApiKey, resolveApiKey } from "@/lib/auth/api-keys";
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
    sql`TRUNCATE mcp_server, api_key, api_key_mcp_server, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function makeEmbeddingModel() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Universal MCP test",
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

describe("collection create → universal MCP endpoint", () => {
  it("ensures a universal endpoint for the model; externallyManaged is endpoint-owned, not inherited", async () => {
    const model = await makeEmbeddingModel();
    const result = await createCollectionWithPairedMcp({
      slug: "handbook",
      name: "Handbook",
      embeddingModelId: model.id,
      externallyManaged: true,
    });

    expect(result.collection.externallyManaged).toBe(true);
    expect(result.mcpServer.kind).toBe("universal");
    expect(result.mcpServer.embeddingModelId).toBe(model.id);
    expect(result.mcpServer.templateId).toBeNull();
    expect(result.mcpServer.authMode).toBe("api_key");
    // Shared infra — never inherits a single collection's externallyManaged flag.
    expect(result.mcpServer.externallyManaged).toBe(false);
    expect(result.mcpServer.slug).toMatch(/^universal-\d+$/);
    expect(result.mcpServer.mcpEndpoint).toContain(`/mcp/${result.mcpServer.slug}`);
  });

  it("the endpoint exposes search_knowledge and accepts a restricted api_key granting it", async () => {
    const model = await makeEmbeddingModel();
    const result = await createCollectionWithPairedMcp({
      slug: "handbook",
      name: "Handbook",
      embeddingModelId: model.id,
    });

    const key = await createApiKey({
      name: "handbook access",
      scopeKind: "restricted",
      mcpServerIds: [result.mcpServer.id],
    });
    const resolved = await resolveApiKey(key.cleartext);
    expect(resolved?.apiKeyId).toBe(key.id);
    expect(await apiKeyHasAccessToMcp(key.id, result.mcpServer.id)).toBe(true);
    expect(await resolveApiKey("definitely-wrong-bearer-string-padding")).toBeNull();

    const client = await connectedClientFor(result.mcpServer.id, result.mcpServer.slug);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).toContain("search_knowledge");
  });

  it("collections sharing a model reuse the same universal endpoint (idempotent)", async () => {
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
    expect(b.mcpServer.id).toBe(a.mcpServer.id);
    const rows = await db
      .select()
      .from(mcpServer)
      .where(and(eq(mcpServer.kind, "universal"), eq(mcpServer.embeddingModelId, model.id)));
    expect(rows.length).toBe(1);
  });

  it("optional create can skip the endpoint, or carry a non-api_key auth mode onto it", async () => {
    const model = await makeEmbeddingModel();

    const priv = await createCollectionWithOptionalMcp({
      slug: "private-space",
      name: "Private space",
      embeddingModelId: model.id,
      mcpExposure: { enabled: false },
    });
    expect(priv.mcpServer).toBeNull();
    const none = await db.select().from(mcpServer).where(eq(mcpServer.embeddingModelId, model.id));
    expect(none.length).toBe(0);

    const exposed = await createCollectionWithOptionalMcp({
      slug: "permits",
      name: "Permits",
      embeddingModelId: model.id,
      mcpExposure: { enabled: true, auth: { mode: "none" } },
    });
    expect(exposed.mcpServer?.kind).toBe("universal");
    expect(exposed.mcpServer?.authMode).toBe("none");
  });

  it("deleting a collection leaves the shared endpoint intact", async () => {
    const model = await makeEmbeddingModel();
    const a = await createCollectionWithPairedMcp({
      slug: "keep",
      name: "Keep",
      embeddingModelId: model.id,
    });
    await createCollectionWithPairedMcp({ slug: "drop", name: "Drop", embeddingModelId: model.id });

    const deletedId = await deleteCollectionBySlug("drop");
    expect(deletedId).not.toBeNull();

    // The universal endpoint is shared — it survives the collection delete.
    const rows = await db.select().from(mcpServer).where(eq(mcpServer.id, a.mcpServer.id));
    expect(rows.length).toBe(1);
  });
});

/**
 * `resolveGrantConnections` — the collection → embedding-model → universal
 * endpoint resolution that tells an operator which URL(s) a grant actually
 * connects to. The interesting case is a grant whose collections span more than
 * one embedding model: each model has its own universal endpoint, so the grant
 * resolves to more than one URL (`spansMultipleModels`). A grant with no
 * collection ceiling falls back to the server axis (every reachable endpoint).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollectionWithPairedMcp } from "@/lib/providers/collections";
import { createApiKey, loadApiKeyWithScope } from "@/lib/auth/api-keys";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { resolveGrantConnections } from "@/lib/mcp/grant-connections";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_mcp_server, api_key_collection, collection, collection_embedding_model, embedding_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function makeEmbeddingModel(name: string, modelName: string, dim: number) {
  const cred = await createProviderCredential({ kind: "openai", label: name, apiKey: "sk-test-X" });
  return createEmbeddingModel({ name, providerCredentialId: cred.id, modelName, dim });
}

/** Resolve a freshly-minted grant by id, then run the connection resolver. */
async function connectionsFor(id: string) {
  const grant = await loadApiKeyWithScope(id);
  if (!grant) throw new Error("grant not found");
  return resolveGrantConnections(grant, await listMcpServers());
}

describe("resolveGrantConnections", () => {
  it("resolves collections on different embedding models to separate endpoints", async () => {
    const modelA = await makeEmbeddingModel("Model A", "text-embedding-3-small", 1536);
    const modelB = await makeEmbeddingModel("Model B", "text-embedding-3-large", 3072);
    const { collection: cA, mcpServer: epA } = await createCollectionWithPairedMcp({
      slug: "alpha",
      name: "Alpha",
      embeddingModelId: modelA.id,
    });
    const { collection: cB, mcpServer: epB } = await createCollectionWithPairedMcp({
      slug: "beta",
      name: "Beta",
      embeddingModelId: modelB.id,
    });
    expect(epA.slug).not.toBe(epB.slug);

    const grant = await createApiKey({
      name: "spans two models",
      scopeKind: "all",
      collectionIds: [cA.id, cB.id],
    });
    const conn = await connectionsFor(grant.id);

    expect(conn.spansMultipleModels).toBe(true);
    expect(conn.endpoints.map((e) => e.slug).sort()).toEqual([epA.slug, epB.slug].sort());
    expect(conn.endpoints.find((e) => e.slug === epA.slug)?.mcpUrl).toContain(`/mcp/${epA.slug}`);
  });

  it("resolves collections sharing one model to a single endpoint", async () => {
    const model = await makeEmbeddingModel("Shared", "text-embedding-3-small", 1536);
    const { collection: c1, mcpServer: ep } = await createCollectionWithPairedMcp({
      slug: "one",
      name: "One",
      embeddingModelId: model.id,
    });
    const { collection: c2, mcpServer: ep2 } = await createCollectionWithPairedMcp({
      slug: "two",
      name: "Two",
      embeddingModelId: model.id,
    });
    // Same model ⇒ the universal endpoint is the same idempotent row.
    expect(ep2.slug).toBe(ep.slug);

    const grant = await createApiKey({
      name: "one model",
      scopeKind: "all",
      collectionIds: [c1.id, c2.id],
    });
    const conn = await connectionsFor(grant.id);

    expect(conn.spansMultipleModels).toBe(false);
    expect(conn.endpoints).toHaveLength(1);
    expect(conn.endpoints[0]?.slug).toBe(ep.slug);
  });

  it("falls back to the server axis for an unrestricted (no-collection) grant", async () => {
    const model = await makeEmbeddingModel("Default", "text-embedding-3-small", 1536);
    const { mcpServer: ep } = await createCollectionWithPairedMcp({
      slug: "docs",
      name: "Docs",
      embeddingModelId: model.id,
    });

    const grant = await createApiKey({ name: "global", scopeKind: "all" });
    const conn = await connectionsFor(grant.id);

    expect(conn.spansMultipleModels).toBe(false);
    // Every api_key-mode data endpoint is reachable — here just the one universal.
    expect(conn.endpoints.map((e) => e.slug)).toContain(ep.slug);
  });

  it("clamps a restricted grant to the endpoints it is scoped to", async () => {
    const modelA = await makeEmbeddingModel("A", "text-embedding-3-small", 1536);
    const modelB = await makeEmbeddingModel("B", "text-embedding-3-large", 3072);
    const { collection: cA, mcpServer: epA } = await createCollectionWithPairedMcp({
      slug: "a",
      name: "A",
      embeddingModelId: modelA.id,
    });
    await createCollectionWithPairedMcp({ slug: "b", name: "B", embeddingModelId: modelB.id });

    // Scoped to collection A and only endpoint A — even a global model-B endpoint
    // exists, the grant resolves to A alone.
    const grant = await createApiKey({
      name: "restricted to A",
      scopeKind: "restricted",
      mcpServerIds: [epA.id],
      collectionIds: [cA.id],
    });
    const conn = await connectionsFor(grant.id);

    expect(conn.endpoints.map((e) => e.slug)).toEqual([epA.slug]);
    expect(conn.spansMultipleModels).toBe(false);
  });
});

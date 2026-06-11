/**
 * `resolveGrantConnections` — the collection → embedding-model → universal
 * endpoint resolution that tells an operator which URL(s) a grant actually
 * connects to. The interesting case is a grant whose collections span more than
 * one embedding model: each model has its own universal endpoint, so the grant
 * resolves to more than one URL (`spansMultipleModels`). A grant with no
 * collection ceiling resolves to every api_key-mode data endpoint. System
 * endpoints stay out of the lists, except the management control plane for a
 * grant that explicitly carries the `management` capability.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollectionWithPairedMcp } from "@/lib/providers/collections";
import { createApiKey, loadApiKeyWithScope } from "@/lib/auth/api-keys";
import { listMcpServers } from "@/lib/mcp/mcp-servers";
import { ensureSystemTemplateServers } from "@/lib/mcp/provisioning";
import { resolveGrantConnections } from "@/lib/mcp/grant-connections";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_collection, collection, collection_embedding_model, embedding_model, provider_credential RESTART IDENTITY CASCADE`,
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
      collectionIds: [c1.id, c2.id],
    });
    const conn = await connectionsFor(grant.id);

    expect(conn.spansMultipleModels).toBe(false);
    expect(conn.endpoints).toHaveLength(1);
    expect(conn.endpoints[0]?.slug).toBe(ep.slug);
  });

  it("resolves an unceilinged (no-collection) grant to every api_key-mode data endpoint", async () => {
    const model = await makeEmbeddingModel("Default", "text-embedding-3-small", 1536);
    const { mcpServer: ep } = await createCollectionWithPairedMcp({
      slug: "docs",
      name: "Docs",
      embeddingModelId: model.id,
    });

    const grant = await createApiKey({ name: "global" });
    const conn = await connectionsFor(grant.id);

    expect(conn.spansMultipleModels).toBe(false);
    // Every api_key-mode data endpoint is reachable — here just the one universal.
    expect(conn.endpoints.map((e) => e.slug)).toContain(ep.slug);
  });

  it("clamps a collection-ceilinged grant to its collections' universal endpoints", async () => {
    const modelA = await makeEmbeddingModel("A", "text-embedding-3-small", 1536);
    const modelB = await makeEmbeddingModel("B", "text-embedding-3-large", 3072);
    const { collection: cA, mcpServer: epA } = await createCollectionWithPairedMcp({
      slug: "a",
      name: "A",
      embeddingModelId: modelA.id,
    });
    await createCollectionWithPairedMcp({ slug: "b", name: "B", embeddingModelId: modelB.id });

    // Ceilinged to collection A — even though a model-B universal endpoint
    // exists, the grant resolves to A's endpoint alone.
    const grant = await createApiKey({
      name: "ceilinged to A",
      collectionIds: [cA.id],
    });
    const conn = await connectionsFor(grant.id);

    expect(conn.endpoints.map((e) => e.slug)).toEqual([epA.slug]);
    expect(conn.spansMultipleModels).toBe(false);
  });

  it("keeps system endpoints out for grants without the management capability", async () => {
    await ensureSystemTemplateServers();
    const model = await makeEmbeddingModel("Sys", "text-embedding-3-small", 1536);
    const { mcpServer: ep } = await createCollectionWithPairedMcp({
      slug: "data",
      name: "Data",
      embeddingModelId: model.id,
    });

    // Null capability ceiling = every implicit bundle, but never the
    // explicit-only management bundle — the control plane stays hidden.
    const grant = await createApiKey({ name: "unscoped" });
    const conn = await connectionsFor(grant.id);

    expect(conn.endpoints.map((e) => e.slug)).toEqual([ep.slug]);
  });

  it("includes the management endpoint for a grant carrying the management capability", async () => {
    await ensureSystemTemplateServers();
    const model = await makeEmbeddingModel("Mgmt", "text-embedding-3-small", 1536);
    const { collection: c, mcpServer: ep } = await createCollectionWithPairedMcp({
      slug: "kb",
      name: "KB",
      embeddingModelId: model.id,
    });

    // Management-only grant: reaches the control plane (and, having no
    // collection ceiling, every data endpoint) — but never grounding.
    const admin = await createApiKey({ name: "admin", capabilities: ["management"] });
    const adminConn = await connectionsFor(admin.id);
    expect(adminConn.endpoints.map((e) => e.slug).sort()).toEqual(["management", ep.slug].sort());
    expect(adminConn.endpoints.find((e) => e.slug === "management")?.mcpUrl).toContain(
      "/mcp/management",
    );

    // Collection-ceilinged grant: management rides along on the capability
    // axis, orthogonal to the collection resolution.
    const scoped = await createApiKey({
      name: "scoped admin",
      collectionIds: [c.id],
      capabilities: ["knowledge", "management"],
    });
    const scopedConn = await connectionsFor(scoped.id);
    expect(scopedConn.endpoints.map((e) => e.slug).sort()).toEqual(["management", ep.slug].sort());
  });
});

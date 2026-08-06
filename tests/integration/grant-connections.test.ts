/**
 * `resolveGrantConnections` — the collection → endpoint resolution that tells
 * an operator which URL(s) a grant actually connects to: every authenticated
 * data endpoint whose template parameters reference a ceiling collection (the
 * paired knowledge endpoint at minimum), tagged with its auth mode so
 * consumers can filter to what their credential model supports. A grant with
 * no collection ceiling resolves to every authenticated data endpoint.
 * System endpoints stay out of the lists, except the management control plane
 * for a grant that explicitly carries the `management` capability.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { seedCollectionWithEndpoint as createCollectionWithPairedMcp } from "../helpers/seed-collection";
import { createApiKey, loadApiKeyWithScope } from "@/lib/auth/api-keys";
import { listMcpServers, updateMcpServer } from "@/lib/mcp/mcp-servers";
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
  it("resolves each ceiling collection to its paired endpoint", async () => {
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
      name: "spans two collections",
      collectionIds: [cA.id, cB.id],
    });
    const conn = await connectionsFor(grant.id);

    expect(conn.endpoints.map((e) => e.slug).sort()).toEqual([epA.slug, epB.slug].sort());
    expect(conn.endpoints.find((e) => e.slug === epA.slug)?.mcpUrl).toContain(`/mcp/${epA.slug}`);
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

    // Every api_key-mode data endpoint is reachable — here the paired endpoint.
    expect(conn.endpoints.map((e) => e.slug)).toContain(ep.slug);
  });

  it("resolves an EXPLICITLY EMPTY ceiling to no data endpoint at all", async () => {
    const model = await makeEmbeddingModel("Default", "text-embedding-3-small", 1536);
    await createCollectionWithPairedMcp({
      slug: "docs",
      name: "Docs",
      embeddingModelId: model.id,
    });

    // `[]` is not "unrestricted" — it is a real ceiling reaching no corpus, the
    // shape a service published without durable knowledge mints. Widening it to
    // every endpoint would hand that service the whole deployment.
    const grant = await createApiKey({ name: "empty ceiling", collectionIds: [] });
    const conn = await connectionsFor(grant.id);

    expect(conn.endpoints).toEqual([]);
  });

  it("clamps a collection-ceilinged grant to its collections' endpoints", async () => {
    const modelA = await makeEmbeddingModel("A", "text-embedding-3-small", 1536);
    const modelB = await makeEmbeddingModel("B", "text-embedding-3-large", 3072);
    const { collection: cA, mcpServer: epA } = await createCollectionWithPairedMcp({
      slug: "a",
      name: "A",
      embeddingModelId: modelA.id,
    });
    await createCollectionWithPairedMcp({ slug: "b", name: "B", embeddingModelId: modelB.id });

    // Ceilinged to collection A — even though B's paired endpoint exists,
    // the grant resolves to A's endpoint alone.
    const grant = await createApiKey({
      name: "ceilinged to A",
      collectionIds: [cA.id],
    });
    const conn = await connectionsFor(grant.id);

    expect(conn.endpoints.map((e) => e.slug)).toEqual([epA.slug]);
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

  it("keeps oauth-mode endpoints in the resolution, tagged with their auth mode", async () => {
    const model = await makeEmbeddingModel("Model T", "text-embedding-3-small", 1536);
    const { collection: c, mcpServer: ep } = await createCollectionWithPairedMcp({
      slug: "tagged",
      name: "Tagged",
      embeddingModelId: model.id,
    });
    // Flip the paired endpoint to enterprise mode — it still exposes the same
    // collection, so the grant still resolves there; the tag tells consumers
    // that a static bearer won't open it (per-user JWTs + backing grant do).
    await updateMcpServer(ep.slug, { auth: { mode: "enterprise_oauth" } });

    const grant = await createApiKey({ name: "tagged grant", collectionIds: [c.id] });
    const { endpoints } = await connectionsFor(grant.id);
    expect(endpoints).toHaveLength(1);
    expect(endpoints[0]).toMatchObject({ slug: ep.slug, authMode: "enterprise_oauth" });

    // An api_key endpoint carries its tag too.
    await updateMcpServer(ep.slug, { auth: { mode: "api_key" } });
    const back = await connectionsFor(grant.id);
    expect(back.endpoints[0]).toMatchObject({ slug: ep.slug, authMode: "api_key" });
  });
});

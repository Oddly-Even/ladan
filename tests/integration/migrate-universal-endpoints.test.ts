/**
 * Stage 2.5 migration: legacy per-collection knowledge/feeds/open-eplatform
 * servers collapse onto the model's universal endpoint, with restricted grants
 * re-pointed so a key keeps reaching the same corpus. Non-subsumed templates
 * (grounding, file-workbench, …) and the universal endpoints survive. Idempotent.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql, and, eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { apiKeyMcpServer, mcpServer } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { provisionMcpFromTemplate } from "@/lib/mcp/provisioning";
import { createApiKey } from "@/lib/auth/api-keys";
import { migrateToUniversalEndpoints } from "@/lib/mcp/migrate-universal";
import { closeQueueConnections } from "@/lib/queue/queues";
import "@/mcp-templates";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_mcp_server, api_key_collection, collection, embedding_model, embedding_cache, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function makeModel() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Migrate test",
    apiKey: "sk-test-XXXX",
  });
  return createEmbeddingModel({
    name: "Migrate embed",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
}

async function universalFor(embeddingModelId: string) {
  const [row] = await db
    .select()
    .from(mcpServer)
    .where(and(eq(mcpServer.kind, "universal"), eq(mcpServer.embeddingModelId, embeddingModelId)))
    .limit(1);
  return row ?? null;
}

describe("migrateToUniversalEndpoints", () => {
  it("retires a legacy paired knowledge server and re-points its restricted grant", async () => {
    const model = await makeModel();
    // Simulate pre-migration state: a collection + its legacy per-collection
    // knowledge server (the old auto-pairing) with a restricted grant.
    await createCollection({ slug: "handbook", name: "Handbook", embeddingModelId: model.id });
    const legacy = await provisionMcpFromTemplate({
      slug: "handbook",
      name: "Handbook (knowledge)",
      templateId: "knowledge",
      parameterValues: { collections: ["handbook"] },
    });
    const key = await createApiKey({
      name: "handbook key",
      scopeKind: "restricted",
      mcpServerIds: [legacy.id],
      collectionIds: [], // unrestricted collections — narrowing was the server
    });

    const result = await migrateToUniversalEndpoints();
    expect(result.ensuredEndpoints).toBe(1);
    expect(result.retiredServers).toBe(1);
    expect(result.repointedGrants).toBe(1);

    // Legacy server is gone; the universal endpoint exists.
    const legacyRows = await db.select().from(mcpServer).where(eq(mcpServer.id, legacy.id));
    expect(legacyRows.length).toBe(0);
    const universal = await universalFor(model.id);
    expect(universal).not.toBeNull();

    // The grant now points at the universal endpoint (and only it).
    const grants = await db
      .select({ mcpServerId: apiKeyMcpServer.mcpServerId })
      .from(apiKeyMcpServer)
      .where(eq(apiKeyMcpServer.apiKeyId, key.id));
    expect(grants.map((g) => g.mcpServerId)).toEqual([universal!.id]);
  });

  it("retires a model-keyed file-workbench server (no collections) and re-points its grant", async () => {
    const model = await makeModel();
    // Legacy file-workbench row keyed on embedding_model_id, on a model with NO
    // collections — the universal endpoint must be ensured on demand.
    const [fw] = await db
      .insert(mcpServer)
      .values({
        slug: "files",
        name: "Files",
        templateId: "file-workbench",
        parameterValues: { embedding_model_id: model.id },
      })
      .returning();
    const key = await createApiKey({
      name: "files key",
      scopeKind: "restricted",
      mcpServerIds: [fw!.id],
    });

    const result = await migrateToUniversalEndpoints();
    expect(result.retiredServers).toBe(1);
    expect(result.repointedGrants).toBe(1);

    const fwRows = await db.select().from(mcpServer).where(eq(mcpServer.id, fw!.id));
    expect(fwRows.length).toBe(0);
    const universal = await universalFor(model.id);
    expect(universal).not.toBeNull();
    const grants = await db
      .select({ mcpServerId: apiKeyMcpServer.mcpServerId })
      .from(apiKeyMcpServer)
      .where(eq(apiKeyMcpServer.apiKeyId, key.id));
    expect(grants.map((g) => g.mcpServerId)).toEqual([universal!.id]);
  });

  it("keeps non-subsumed templates and gateways, and is idempotent", async () => {
    const model = await makeModel();
    await createCollection({ slug: "c", name: "C", embeddingModelId: model.id });

    // A non-subsumed template (grounding) must survive untouched.
    const grounding = await provisionMcpFromTemplate({
      slug: "grounding",
      name: "Grounding",
      templateId: "grounding",
      parameterValues: { organization_name: "Acme" },
    });

    const first = await migrateToUniversalEndpoints();
    expect(first.ensuredEndpoints).toBe(1);

    const groundingRows = await db.select().from(mcpServer).where(eq(mcpServer.id, grounding.id));
    expect(groundingRows.length).toBe(1);

    // Second run: universal already exists, no legacy left → pure no-op.
    const second = await migrateToUniversalEndpoints();
    expect(second.retiredServers).toBe(0);
    expect(second.repointedGrants).toBe(0);
    const universals = await db
      .select()
      .from(mcpServer)
      .where(and(eq(mcpServer.kind, "universal"), eq(mcpServer.embeddingModelId, model.id)));
    expect(universals.length).toBe(1);
  });
});

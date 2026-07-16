/**
 * Flöde's data projection (`loadFlowData`) is readable by every operator role
 * (viewer included), so it must ship names and connectivity ONLY — never
 * bearers, token previews, or provider config. These tests pin the projected
 * shapes down to their exact key sets.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createDatasetSourceForCollection } from "@/lib/data-sources/data-sources";
import { createApiKey } from "@/lib/auth/api-keys";
import { loadFlowData } from "@/lib/chain/flow-data";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE api_key, mcp_server, collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, uploaded_file, completion_endpoint, grant_target_binding RESTART IDENTITY CASCADE`,
  );
});

describe("loadFlowData", () => {
  it("projects names + connectivity only — no bearer or config fields", async () => {
    const cred = await createProviderCredential({
      kind: "openai",
      label: "flow-cred",
      apiKey: "sk-test-flow-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "flow-model",
      providerCredentialId: cred.id,
      modelName: "fake-embed-1536",
      dim: 1536,
    });
    const col = await createCollection({
      slug: "flow-space",
      name: "Flow Space",
      embeddingModelId: model.id,
    });
    await createDatasetSourceForCollection("flow-space", {
      name: "Kolada KPIs",
      config: { provider: "kolada", secretish: "should-never-surface" },
    });
    await createApiKey({ name: "Flow grant", collectionIds: [col.id] });

    const data = await loadFlowData({ locale: "sv", chatToolLabel: "Chatt" });

    const source = data.sources.find((s) => s.name === "Kolada KPIs");
    expect(source).toBeDefined();
    expect(Object.keys(source!).sort()).toEqual([
      "attention",
      "collectionId",
      "id",
      "kind",
      "name",
    ]);

    const space = data.spaces.find((s) => s.slug === "flow-space");
    expect(space).toBeDefined();
    expect(Object.keys(space!).sort()).toEqual(["id", "name", "slug"]);

    const delivery = data.deliveries.find((d) => d.name === "Flow grant");
    expect(delivery).toBeDefined();
    expect(Object.keys(delivery!).sort()).toEqual(["id", "name", "spaceIds", "toolKey"]);
    expect(delivery!.spaceIds).toEqual([col.id]);
    expect(delivery!.toolKey).toBeNull();

    for (const tool of data.tools) {
      expect(Object.keys(tool).sort()).toEqual(["href", "key", "label", "vendor"]);
    }
  });

  it("excludes revoked grants", async () => {
    const created = await createApiKey({ name: "Doomed grant" });
    await db.execute(sql`UPDATE api_key SET revoked_at = now() WHERE id = ${created.id}`);

    const data = await loadFlowData({ locale: "sv", chatToolLabel: "Chatt" });
    expect(data.deliveries.find((d) => d.name === "Doomed grant")).toBeUndefined();
  });
});

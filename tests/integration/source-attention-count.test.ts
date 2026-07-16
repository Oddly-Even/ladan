/**
 * `countSourcesNeedingAttention` backs the sidebar's Källor attention dot on
 * every app-shell render — it must agree with the Källhälsa classifier and
 * read zero for healthy/fresh sources.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createDatasetSourceForCollection } from "@/lib/data-sources/data-sources";
import { loadSourceHealthOverview } from "@/lib/health/source-overview";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, crawl_source, crawl_run, data_source, source_document, chunk, uploaded_file RESTART IDENTITY CASCADE`,
  );
});

describe("source attention count", () => {
  // The TTL-cached `countSourcesNeedingAttention` wrapper can't be exercised
  // across fixtures (its cache spans this file's tests), so assert on the
  // underlying overview it counts from.
  it("a fresh, healthy dataset source needs no attention", async () => {
    const cred = await createProviderCredential({
      kind: "openai",
      label: "attn-cred",
      apiKey: "sk-test-attn-XXXX",
    });
    const model = await createEmbeddingModel({
      name: "attn-model",
      providerCredentialId: cred.id,
      modelName: "fake-embed-1536",
      dim: 1536,
    });
    await createCollection({ slug: "attn-space", name: "Attn", embeddingModelId: model.id });
    await createDatasetSourceForCollection("attn-space", {
      name: "Kolada KPIs",
      config: { provider: "kolada" },
    });

    const overview = await loadSourceHealthOverview();
    expect(overview.all.length).toBeGreaterThan(0);
    expect(overview.attention.length).toBe(0);
  });
});

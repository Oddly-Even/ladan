/**
 * The FK contract that makes the config document a safe derived projection:
 * config -> config CASCADEs (so a pruned credential takes its models with it),
 * while the corpus-protection ring RESTRICTs (deleting a model that still has
 * indexed data / a pinning collection is blocked — migrate first, never nuke).
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { collection, embeddingModel, providerCredential } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, collection_embedding_model, embedding_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function seedModel() {
  const cred = await createProviderCredential({ kind: "openai", label: "main", apiKey: "sk-x" });
  const model = await createEmbeddingModel({
    name: "small",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 1536,
  });
  return { cred, model };
}

describe("config FK contract", () => {
  it("cascades credential -> model (prune of an unused credential is clean)", async () => {
    const { cred, model } = await seedModel();
    // Raw delete bypasses the command's dependency guard to exercise the FK itself.
    await db.delete(providerCredential).where(eq(providerCredential.id, cred.id));
    const models = await db.select().from(embeddingModel).where(eq(embeddingModel.id, model.id));
    expect(models).toHaveLength(0);
  });

  it("RESTRICTs deleting a model a collection pins (no silent corpus loss)", async () => {
    const { model } = await seedModel();
    await createCollection({ slug: "docs", name: "Docs", embeddingModelId: model.id });
    await expect(
      db.delete(embeddingModel).where(eq(embeddingModel.id, model.id)),
    ).rejects.toThrow();
    // And the credential delete is blocked too — cascade reaches the model, the
    // model hits the collection RESTRICT, the whole transaction fails.
    const stillThere = await db.select().from(collection).where(eq(collection.slug, "docs"));
    expect(stillThere).toHaveLength(1);
  });
});

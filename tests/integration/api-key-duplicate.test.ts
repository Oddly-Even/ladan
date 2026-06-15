/**
 * Duplicate a grant: clone its config into a NEW grant with its own fresh token,
 * leaving the source (and its existing consumers) untouched. Asserts the copied
 * config, a distinct token, the lineage link, and that the clone is born
 * unprovisioned.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { apiKey } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import {
  createApiKey,
  duplicateApiKey,
  listRelatedGrants,
  loadApiKeyWithScope,
} from "@/lib/auth/api-keys";
import { findBindingForGrant, recordBinding } from "@/lib/grants/target-bindings";
import { closeQueueConnections } from "@/lib/queue/queues";

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_collection, api_key_user_binding, resource_tag, collection, embedding_model, provider_credential, grant_target_binding RESTART IDENTITY CASCADE`,
  );
});

async function makeCollection(slug: string): Promise<string> {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: 3,
  });
  const c = await createCollection({ slug, name: `Test ${slug}`, embeddingModelId: model.id });
  return c.id;
}

async function tokenPrefix(id: string): Promise<string> {
  const [row] = await db
    .select({ p: apiKey.tokenLookupPrefix })
    .from(apiKey)
    .where(eq(apiKey.id, id))
    .limit(1);
  return row!.p;
}

describe("duplicateApiKey", () => {
  it("clones the full config into a new grant with its own token, linked to the source", async () => {
    const collectionId = await makeCollection("dup");
    const source = await createApiKey({
      name: "Dev guidelines",
      surfaces: ["mcp"],
      collectionIds: [collectionId],
      capabilities: ["knowledge"],
      origin: "manual",
      groupLabel: "Team A",
      tags: [{ key: "dev", label: "dev" }],
      bindings: [{ claimType: "role", claimValue: "developer", tagKey: "guidelines" }],
      unmappedUserAccess: "ceiling",
    });

    const clone = await duplicateApiKey(source.id);
    if (!clone) throw new Error("expected a clone");

    // A NEW grant with its OWN token — the source's bearer is never touched.
    expect(clone.id).not.toBe(source.id);
    expect(await tokenPrefix(clone.id)).not.toBe(await tokenPrefix(source.id));
    expect(clone.cleartext).not.toBe(source.cleartext);

    // The config is copied wholesale.
    const scope = await loadApiKeyWithScope(clone.id);
    expect(scope?.name).toBe("Dev guidelines (copy)");
    expect(scope?.collectionIds).toEqual([collectionId]);
    expect(scope?.capabilities).toEqual(["knowledge"]);
    expect(scope?.surfaces).toEqual(["mcp"]);
    expect(scope?.groupLabel).toBe("Team A");
    expect(scope?.unmappedUserAccess).toBe("ceiling");
    expect(scope?.tags.map((t) => t.label)).toEqual(["dev"]);
    expect(scope?.bindings).toEqual([
      { claimType: "role", claimValue: "developer", tagKey: "guidelines" },
    ]);

    // Lineage is recorded both ways.
    expect(scope?.derivedFromApiKeyId).toBe(source.id);
    const fromSource = await listRelatedGrants(source.id);
    expect(fromSource.copies.map((c) => c.id)).toEqual([clone.id]);
    const fromClone = await listRelatedGrants(clone.id);
    expect(fromClone.parent?.id).toBe(source.id);
  });

  it("honors a name override and is born unprovisioned even when the source is provisioned", async () => {
    const collectionId = await makeCollection("dup2");
    const source = await createApiKey({ name: "Base", collectionIds: [collectionId] });
    // Provision the source to a target — the clone must NOT inherit the binding.
    await recordBinding({
      apiKeyId: source.id,
      targetType: "eneo",
      connectionId: collectionId, // any uuid; the binding is what we assert on
      targetRef: "space-1",
      toolServerUrls: [],
      modelCreated: false,
    });

    const clone = await duplicateApiKey(source.id, { name: "For Alice" });
    if (!clone) throw new Error("expected a clone");
    expect(clone.name).toBe("For Alice");
    expect(await findBindingForGrant(clone.id)).toBeNull();
    // The source keeps its binding.
    expect(await findBindingForGrant(source.id)).not.toBeNull();
  });
});

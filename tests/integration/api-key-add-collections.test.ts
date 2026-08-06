/**
 * `addApiKeyCollectionsCommand` — the union-into-ceiling op the goal funnel uses
 * to attach a freshly-built space to an existing grant (instead of minting a new
 * one). Verifies:
 *   - a restricted grant gets the new collection unioned into its ceiling;
 *   - an unrestricted grant stays unrestricted (no-op — it already reaches it);
 *   - an `admin.api_key.add_collections` audit row is written;
 *   - caller-ceiling attenuation rejects a collection outside a scoped minting
 *     key's own ceiling.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { and, eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { createApiKey, loadApiKeyWithScope } from "@/lib/auth/api-keys";
import { addApiKeyCollectionsCommand } from "@/lib/commands/api-keys";
import { authzFromActor } from "@/lib/auth/authz-context";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 1536;

const operator = authzFromActor({
  kind: "operator",
  userId: "00000000-0000-0000-0000-000000000001",
  role: "admin",
});

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE mcp_server, api_key, api_key_collection, collection, embedding_model, embedding_cache, provider_credential, audit_log RESTART IDENTITY CASCADE`,
  );
});

async function collections() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Add-collections test",
    apiKey: "sk-test-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "Test embedding model",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const a = await createCollection({ slug: "a", name: "A", embeddingModelId: model.id });
  const b = await createCollection({ slug: "b", name: "B", embeddingModelId: model.id });
  const c = await createCollection({ slug: "c", name: "C", embeddingModelId: model.id });
  return { a, b, c };
}

describe("addApiKeyCollectionsCommand", () => {
  it("unions the new collection into a restricted grant's ceiling", async () => {
    const { a, b } = await collections();
    const grant = await createApiKey({ name: "restricted", collectionIds: [a.id] });

    await addApiKeyCollectionsCommand(operator, grant.id, { collections: [b.id] });

    const after = await loadApiKeyWithScope(grant.id);
    expect(after?.collectionIds?.sort()).toEqual([a.id, b.id].sort());
  });

  it("does not duplicate a collection the grant already reaches", async () => {
    const { a, b } = await collections();
    const grant = await createApiKey({ name: "restricted", collectionIds: [a.id, b.id] });

    await addApiKeyCollectionsCommand(operator, grant.id, { collections: [b.id] });

    const after = await loadApiKeyWithScope(grant.id);
    expect(after?.collectionIds?.sort()).toEqual([a.id, b.id].sort());
  });

  it("is a no-op on an unrestricted grant (stays unrestricted)", async () => {
    const { a } = await collections();
    const grant = await createApiKey({ name: "unrestricted" }); // omitted ceiling

    await addApiKeyCollectionsCommand(operator, grant.id, { collections: [a.id] });

    const after = await loadApiKeyWithScope(grant.id);
    expect(after?.collectionIds).toBeNull();
  });

  it("widens an explicitly EMPTY ceiling instead of treating it as unrestricted", async () => {
    const { a } = await collections();
    // `[]` is the shape a collection-less service mints: a real ceiling that
    // reaches nothing. Adding to it must produce exactly [a], never "all".
    const grant = await createApiKey({ name: "empty ceiling", collectionIds: [] });
    expect((await loadApiKeyWithScope(grant.id))?.collectionIds).toEqual([]);

    await addApiKeyCollectionsCommand(operator, grant.id, { collections: [a.id] });

    const after = await loadApiKeyWithScope(grant.id);
    expect(after?.collectionIds).toEqual([a.id]);
  });

  it("writes an admin.api_key.add_collections audit row", async () => {
    const { a, b } = await collections();
    const grant = await createApiKey({ name: "restricted", collectionIds: [a.id] });

    await addApiKeyCollectionsCommand(operator, grant.id, { collections: [b.id] });

    const audit = await db
      .select()
      .from(auditLog)
      .where(
        and(eq(auditLog.action, "admin.api_key.add_collections"), eq(auditLog.targetId, grant.id)),
      );
    expect(audit).toHaveLength(1);
  });

  it("rejects a collection outside a scoped minting key's ceiling", async () => {
    const { a, b } = await collections();
    // Target grant + minting key both scoped to {A}.
    const target = await createApiKey({ name: "target", collectionIds: [a.id] });
    const minting = await createApiKey({ name: "minting", collectionIds: [a.id] });
    const callerAuthz = authzFromActor({
      kind: "api-key",
      apiKeyId: minting.id,
      capabilities: null,
    });

    await expect(
      addApiKeyCollectionsCommand(callerAuthz, target.id, { collections: [b.id] }),
    ).rejects.toThrow(/outside the minting key/i);
  });
});

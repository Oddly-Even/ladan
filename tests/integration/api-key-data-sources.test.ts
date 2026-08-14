import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

// The route resolves an operator `AuthzContext` and hands it to the command.
// Stub the session adapter to land inside the handler as an authorized admin;
// the role matrix itself is covered by rbac.test.ts.
vi.mock("@/lib/auth/authz", async () => {
  const { makeAuthzContext } = await import("@/lib/auth/authz-context");
  const { abilityForRole } = await import("@/lib/auth/rbac");
  return {
    requireCanApi: async () => ({ user: null, denied: null }),
    authzFromSessionApi: async () => ({
      authz: makeAuthzContext({
        actorKind: "operator" as const,
        actorRef: "00000000-0000-4000-8000-0000000000aa",
        ability: abilityForRole("admin"),
      }),
      denied: null,
    }),
  };
});

import { PUT } from "@/app/api/api-keys/[id]/data-sources/route";
import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { apiKeyHasAccessToDataSource, createApiKey } from "@/lib/auth/api-keys";
import { authzFromActor } from "@/lib/auth/authz-context";
import { setApiKeyDataSourcesCommand } from "@/lib/commands/api-keys";
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { createCollection } from "@/lib/providers/collections";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";

const DIM = 32;

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE audit_log, api_key, api_key_data_source, collection, data_source, embedding_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function seed() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Scope test",
    apiKey: "sk-test-scope-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "Scope embedding",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const collection = await createCollection({
    slug: "scope-docs",
    name: "Scope docs",
    embeddingModelId: model.id,
  });
  const a = await createPushDataSourceForCollection(collection.slug, { name: "Source A" });
  const b = await createPushDataSourceForCollection(collection.slug, { name: "Source B" });
  const key = await createApiKey({ name: "push scope key" });
  return { a, b, key };
}

function putRequest(keyId: string, dataSourceIds: string[]): Request {
  return new Request(`http://localhost:3001/api/api-keys/${keyId}/data-sources`, {
    method: "PUT",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ dataSourceIds }),
  });
}

describe("api key data-source scoping endpoint", () => {
  it("narrows and clears data-source access without SQL (no rows ⇒ unrestricted)", async () => {
    const { a, b, key } = await seed();

    // No api_key_data_source rows → the key is unrestricted (reaches both).
    expect(await apiKeyHasAccessToDataSource(key.id, a.id)).toBe(true);
    expect(await apiKeyHasAccessToDataSource(key.id, b.id)).toBe(true);

    const granted = await PUT(putRequest(key.id, [a.id]), {
      params: Promise.resolve({ id: key.id }),
    });
    expect(granted.status).toBe(200);
    const body = (await granted.json()) as { dataSourceIds: string[] };
    expect(body.dataSourceIds).toEqual([a.id]);

    // Rows present → exactly those sources.
    expect(await apiKeyHasAccessToDataSource(key.id, a.id)).toBe(true);
    expect(await apiKeyHasAccessToDataSource(key.id, b.id)).toBe(false);

    // Replace with an empty set → back to unrestricted.
    const cleared = await PUT(putRequest(key.id, []), {
      params: Promise.resolve({ id: key.id }),
    });
    expect(cleared.status).toBe(200);
    expect(await apiKeyHasAccessToDataSource(key.id, a.id)).toBe(true);
    expect(await apiKeyHasAccessToDataSource(key.id, b.id)).toBe(true);

    const [audit] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "admin.api_key.set_data_sources"));
    expect(audit?.result).toBe("ok");
  });

  it("404s for an unknown key", async () => {
    await seed();
    const res = await PUT(putRequest("11111111-1111-4111-8111-111111111111", []), {
      params: Promise.resolve({ id: "11111111-1111-4111-8111-111111111111" }),
    });
    expect(res.status).toBe(404);
  });
});

describe("data-source ceiling for api-key actors", () => {
  it("a source-clamped minting key cannot grant sources outside its own reach", async () => {
    const { a, b, key } = await seed();
    // Parent reaches source A only.
    await PUT(putRequest(key.id, [a.id]), { params: Promise.resolve({ id: key.id }) });
    const child = await createApiKey({ name: "child key" });
    const authz = authzFromActor({ kind: "api-key", apiKeyId: key.id, capabilities: null });
    await expect(setApiKeyDataSourcesCommand(authz, child.id, [b.id])).rejects.toThrow(
      /outside the minting key's ceiling/i,
    );
    // An empty set now means "every source" — also wider than the parent.
    await expect(setApiKeyDataSourcesCommand(authz, child.id, [])).rejects.toThrow(
      /unrestricted push-source access/i,
    );
    await setApiKeyDataSourcesCommand(authz, child.id, [a.id]);
    expect(await apiKeyHasAccessToDataSource(child.id, a.id)).toBe(true);
    expect(await apiKeyHasAccessToDataSource(child.id, b.id)).toBe(false);
  });

  it("an unclamped minting key may grant any source", async () => {
    const { b, key } = await seed();
    const unclampedParent = await createApiKey({ name: "unclamped parent" });
    const authz = authzFromActor({
      kind: "api-key",
      apiKeyId: unclampedParent.id,
      capabilities: null,
    });
    await setApiKeyDataSourcesCommand(authz, key.id, [b.id]);
    expect(await apiKeyHasAccessToDataSource(key.id, b.id)).toBe(true);
  });
});

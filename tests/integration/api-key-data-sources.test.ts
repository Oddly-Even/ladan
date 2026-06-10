import { beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

// The route gates on `requireCanApi` (RBAC). Stub it to land inside the handler
// as an authorized operator; the role matrix itself is covered by rbac.test.ts.
vi.mock("@/lib/auth/authz", () => ({
  requireCanApi: async () => ({ user: null, denied: null }),
}));

import { PUT } from "@/app/api/api-keys/[id]/data-sources/route";
import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { apiKeyHasAccessToDataSource, createApiKey } from "@/lib/auth/api-keys";
import { authzFromActor } from "@/lib/auth/authz-context";
import { setApiKeyDataSourcesCommand } from "@/lib/commands/api-keys";
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { createMcpServer } from "@/lib/mcp/mcp-servers";
import { createCollection } from "@/lib/providers/collections";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";

const DIM = 32;

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE audit_log, api_key, api_key_data_source, api_key_mcp_server, mcp_server, collection, data_source, embedding_model, provider_credential RESTART IDENTITY CASCADE`,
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
  const server = await createMcpServer({ slug: "scope-mcp", name: "Scope MCP" });
  const key = await createApiKey({
    name: "restricted scope key",
    scopeKind: "restricted",
    mcpServerIds: [server.id],
  });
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
  it("grants and revokes data-source access without SQL", async () => {
    const { a, b, key } = await seed();

    // No grants → restricted key reaches neither source.
    expect(await apiKeyHasAccessToDataSource(key.id, a.id)).toBe(false);

    const granted = await PUT(putRequest(key.id, [a.id]), {
      params: Promise.resolve({ id: key.id }),
    });
    expect(granted.status).toBe(200);
    const body = (await granted.json()) as { dataSourceIds: string[] };
    expect(body.dataSourceIds).toEqual([a.id]);

    expect(await apiKeyHasAccessToDataSource(key.id, a.id)).toBe(true);
    expect(await apiKeyHasAccessToDataSource(key.id, b.id)).toBe(false);

    // Replace with an empty set → access revoked.
    const cleared = await PUT(putRequest(key.id, []), {
      params: Promise.resolve({ id: key.id }),
    });
    expect(cleared.status).toBe(200);
    expect(await apiKeyHasAccessToDataSource(key.id, a.id)).toBe(false);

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
  it("a restricted minting key cannot grant sources outside its own reach", async () => {
    const { a, b, key } = await seed();
    // Parent reaches source A only.
    await PUT(putRequest(key.id, [a.id]), { params: Promise.resolve({ id: key.id }) });
    const child = await createApiKey({
      name: "child key",
      scopeKind: "restricted",
      apiAccess: true,
    });
    const authz = authzFromActor({ kind: "api-key", apiKeyId: key.id });
    await expect(setApiKeyDataSourcesCommand(authz, child.id, [b.id])).rejects.toThrow(
      /outside the minting key's scope/i,
    );
    await setApiKeyDataSourcesCommand(authz, child.id, [a.id]);
    expect(await apiKeyHasAccessToDataSource(child.id, a.id)).toBe(true);
    expect(await apiKeyHasAccessToDataSource(child.id, b.id)).toBe(false);
  });

  it("a global minting key may grant any source", async () => {
    const { b, key } = await seed();
    const globalParent = await createApiKey({ name: "global parent", scopeKind: "all" });
    const authz = authzFromActor({ kind: "api-key", apiKeyId: globalParent.id });
    await setApiKeyDataSourcesCommand(authz, key.id, [b.id]);
    expect(await apiKeyHasAccessToDataSource(key.id, b.id)).toBe(true);
  });
});

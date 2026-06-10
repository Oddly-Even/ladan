import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

vi.mock("@/lib/data-sources/documents", () => ({
  resolvePushCtx: vi.fn(async () => ({
    collectionId: "00000000-0000-0000-0000-000000000456",
    embeddingModelId: "00000000-0000-0000-0000-000000000789",
    paused: false,
  })),
  upsertPushDocumentRaw: vi.fn(async (_dataSourceId: string, input: { externalId: string }) => ({
    kind: "accepted",
    id: "00000000-0000-0000-0000-000000000123",
    collectionId: "00000000-0000-0000-0000-000000000456",
    externalId: input.externalId,
    status: "pending",
  })),
  deletePushDocument: vi.fn(async (_dataSourceId: string, externalId: string) =>
    externalId === "missing" ? { kind: "not-found" } : { kind: "deleted" },
  ),
}));

import { POST } from "@/app/api/sources/[id]/documents/route";
import { DELETE } from "@/app/api/sources/[id]/documents/[externalId]/route";
import { createApiKey } from "@/lib/auth/api-keys";
import { db } from "@/lib/db/client";
import { apiKeyDataSource, auditLog } from "@/lib/db/schema";
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { createCollection } from "@/lib/providers/collections";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { closeFileIngestQueueConnections } from "@/lib/queue/file-ingest-queue";

const DIM = 32;

afterAll(async () => {
  await closeFileIngestQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE audit_log, api_key, api_key_data_source, mcp_server, collection, data_source, embedding_model, provider_credential RESTART IDENTITY CASCADE`,
  );
});

async function seedScopedKey() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Push API test",
    apiKey: "sk-test-push-api-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "Push API embedding",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const collection = await createCollection({
    slug: "push-api-docs",
    name: "Push API docs",
    embeddingModelId: model.id,
  });
  const source = await createPushDataSourceForCollection(collection.slug, {
    name: "Push source",
  });
  const other = await createPushDataSourceForCollection(collection.slug, {
    name: "Other source",
  });
  const key = await createApiKey({ name: "scoped push key" });
  // Rows present ⇒ the key reaches exactly those sources. Scope it to `other`
  // so `source` starts out of scope (no rows at all would mean unrestricted).
  await db.insert(apiKeyDataSource).values({ apiKeyId: key.id, dataSourceId: other.id });
  return { source, key };
}

describe("push document REST API", () => {
  it("requires bearer access scoped to the data source", async () => {
    const { source, key } = await seedScopedKey();

    const outOfScope = await POST(
      new Request(`http://localhost:3001/api/sources/${source.id}/documents`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key.cleartext}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ externalId: "doc-1", text: "hello" }),
      }),
      { params: Promise.resolve({ id: source.id }) },
    );
    expect(outOfScope.status).toBe(401);

    await db.insert(apiKeyDataSource).values({ apiKeyId: key.id, dataSourceId: source.id });

    const accepted = await POST(
      new Request(`http://localhost:3001/api/sources/${source.id}/documents`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key.cleartext}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ externalId: "doc-1", text: "hello" }),
      }),
      { params: Promise.resolve({ id: source.id }) },
    );
    expect(accepted.status).toBe(202);
    expect((await accepted.json()).status).toBe("pending");

    // A rest-surface key with NO api_key_data_source rows is unrestricted.
    const open = await createApiKey({ name: "open push key" });
    const openRes = await POST(
      new Request(`http://localhost:3001/api/sources/${source.id}/documents`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${open.cleartext}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ externalId: "doc-2", text: "hello" }),
      }),
      { params: Promise.resolve({ id: source.id }) },
    );
    expect(openRes.status).toBe(202);

    // A key without the rest surface never reaches the push routes.
    const mcpOnly = await createApiKey({ name: "mcp only", surfaces: ["mcp"] });
    const noRest = await POST(
      new Request(`http://localhost:3001/api/sources/${source.id}/documents`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${mcpOnly.cleartext}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ externalId: "doc-3", text: "hello" }),
      }),
      { params: Promise.resolve({ id: source.id }) },
    );
    expect(noRest.status).toBe(401);

    const [row] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "data_source.document.upsert"));
    expect(row?.actorKind).toBe("api-key");
    expect(row?.actorRef).toBe(key.id);
    expect(row?.result).toBe("ok");
  });

  it("validates payloads and audits deletes", async () => {
    const { source, key } = await seedScopedKey();
    await db.insert(apiKeyDataSource).values({ apiKeyId: key.id, dataSourceId: source.id });

    const invalid = await POST(
      new Request(`http://localhost:3001/api/sources/${source.id}/documents`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${key.cleartext}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ externalId: "doc-1" }),
      }),
      { params: Promise.resolve({ id: source.id }) },
    );
    expect(invalid.status).toBe(400);

    const deleted = await DELETE(
      new Request(`http://localhost:3001/api/sources/${source.id}/documents/doc-1`, {
        method: "DELETE",
        headers: { authorization: `Bearer ${key.cleartext}` },
      }),
      { params: Promise.resolve({ id: source.id, externalId: "doc-1" }) },
    );
    expect(deleted.status).toBe(204);

    const [row] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "data_source.document.delete"));
    expect(row?.actorRef).toBe(key.id);
    expect(row?.result).toBe("ok");
  });
});

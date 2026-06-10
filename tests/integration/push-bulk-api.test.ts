import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, sql } from "drizzle-orm";

// Controllable backpressure: override only `pendingPushDocCount` so the route
// can be pushed past `PUSH_MAX_QUEUE_DEPTH` on demand; everything else in the
// module stays real (the raw upsert actually writes rows). `vi.hoisted` lets
// the mock factory read a mutable ref.
const { pendingRef } = vi.hoisted(() => ({ pendingRef: { value: 0 } }));
vi.mock("@/lib/data-sources/documents", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/data-sources/documents")>()),
  pendingPushDocCount: vi.fn(async () => pendingRef.value),
}));

import { POST as BULK } from "@/app/api/sources/[id]/documents/bulk/route";
import { GET as STATUS } from "@/app/api/sources/[id]/documents/status/route";
import { db } from "@/lib/db/client";
import { apiKeyDataSource, auditLog, sourceDocument } from "@/lib/db/schema";
import { createApiKey } from "@/lib/auth/api-keys";
import { createPushDataSourceForCollection } from "@/lib/data-sources/data-sources";
import { processPushIngest } from "@/lib/data-sources/process-push-ingest";
import { createCollection } from "@/lib/providers/collections";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { closeReconcileQueueConnections } from "@/lib/queue/reconcile-queue";
import { closeFileIngestQueueConnections } from "@/lib/queue/file-ingest-queue";
import { deterministicEmbedder } from "../helpers/deterministic-embedder";

const DIM = 32;

afterAll(async () => {
  await closeReconcileQueueConnections();
  await closeFileIngestQueueConnections();
});

beforeEach(async () => {
  pendingRef.value = 0;
  await db.execute(
    sql`TRUNCATE audit_log, api_key, api_key_data_source, collection, data_source, source_document, embedding_model, embedding_cache, provider_credential, chunk, usage_event RESTART IDENTITY CASCADE`,
  );
});

async function seed() {
  const cred = await createProviderCredential({
    kind: "openai",
    label: "Bulk push test",
    apiKey: "sk-test-bulk-XXXX",
  });
  const model = await createEmbeddingModel({
    name: "Bulk embedding",
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
    chunkSize: 24,
    chunkOverlap: 0,
  });
  const collection = await createCollection({
    slug: "bulk-docs",
    name: "Bulk docs",
    embeddingModelId: model.id,
  });
  const source = await createPushDataSourceForCollection(collection.slug, { name: "Bulk source" });
  const key = await createApiKey({ name: "bulk key", scopeKind: "all" });
  await db.insert(apiKeyDataSource).values({ apiKeyId: key.id, dataSourceId: source.id });
  return { source, key };
}

function bulkRequest(sourceId: string, token: string, body: unknown): Request {
  return new Request(`http://localhost:3001/api/sources/${sourceId}/documents/bulk`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("bulk push REST API", () => {
  it("accepts a mixed batch with per-item results and drains to ready", async () => {
    const { source, key } = await seed();

    const res = await BULK(
      bulkRequest(source.id, key.cleartext, {
        documents: [
          { externalId: "a", title: "A", text: "Alpha content." },
          { externalId: "b", title: "B", text: "Beta content." },
          { externalId: "a", title: "A dup", text: "Dup content." }, // intra-batch dup
          { externalId: "c", title: "C", text: "   " }, // empty after trim
        ],
      }),
      { params: Promise.resolve({ id: source.id }) },
    );
    expect(res.status).toBe(202);
    const body = (await res.json()) as {
      counts: { accepted: number; unchanged: number; rejected: number; total: number };
      results: Array<{ externalId: string; status: string; error?: string }>;
    };
    expect(body.counts).toEqual({ accepted: 2, unchanged: 0, rejected: 2, total: 4 });
    expect(body.results.map((r) => r.status)).toEqual([
      "accepted",
      "accepted",
      "rejected",
      "rejected",
    ]);
    expect(body.results[2]?.error).toMatch(/duplicate/);

    // Two pending docs written; the drain takes them to ready.
    const pending = await db
      .select()
      .from(sourceDocument)
      .where(eq(sourceDocument.status, "pending"));
    expect(pending).toHaveLength(2);

    await processPushIngest(source.id, {
      embeddingModelFactory: async () => deterministicEmbedder(DIM, "provider"),
    });
    const ready = await db.select().from(sourceDocument).where(eq(sourceDocument.status, "ready"));
    expect(ready).toHaveLength(2);

    const [audit] = await db
      .select()
      .from(auditLog)
      .where(eq(auditLog.action, "data_source.document.bulk_upsert"));
    expect(audit?.actorKind).toBe("api-key");
    expect(audit?.result).toBe("ok");
  });

  it("returns 413 when the batch exceeds PUSH_MAX_BATCH", async () => {
    const { source, key } = await seed();
    const documents = Array.from({ length: 501 }, (_, i) => ({
      externalId: `doc-${i}`,
      text: `content ${i}`,
    }));
    const res = await BULK(bulkRequest(source.id, key.cleartext, { documents }), {
      params: Promise.resolve({ id: source.id }),
    });
    expect(res.status).toBe(413);
  });

  it("requires the ingest capability for writes but not for status reads", async () => {
    const { source } = await seed();
    // A capability-scoped key WITHOUT `ingest`: may poll status, may not write.
    const knowledgeOnly = await createApiKey({
      name: "knowledge-only key",
      scopeKind: "all",
      capabilities: ["knowledge"],
    });
    const denied = await BULK(
      bulkRequest(source.id, knowledgeOnly.cleartext, {
        documents: [{ externalId: "x", text: "X content." }],
      }),
      { params: Promise.resolve({ id: source.id }) },
    );
    expect(denied.status).toBe(403);
    const deniedBody = (await denied.json()) as { error: string };
    expect(deniedBody.error).toMatch(/ingest/);

    const status = await STATUS(
      new Request(`http://localhost:3001/api/sources/${source.id}/documents/status`, {
        headers: { authorization: `Bearer ${knowledgeOnly.cleartext}` },
      }),
      { params: Promise.resolve({ id: source.id }) },
    );
    expect(status.status).toBe(200);

    // An `ingest`-capable key writes fine.
    const ingestKey = await createApiKey({
      name: "ingest key",
      scopeKind: "all",
      capabilities: ["ingest"],
    });
    const accepted = await BULK(
      bulkRequest(source.id, ingestKey.cleartext, {
        documents: [{ externalId: "x", text: "X content." }],
      }),
      { params: Promise.resolve({ id: source.id }) },
    );
    expect(accepted.status).toBe(202);
  });

  it("returns 429 with Retry-After when the pending backlog is saturated", async () => {
    const { source, key } = await seed();
    pendingRef.value = 1_000_000;

    const res = await BULK(
      bulkRequest(source.id, key.cleartext, { documents: [{ externalId: "x", text: "y" }] }),
      { params: Promise.resolve({ id: source.id }) },
    );
    expect(res.status).toBe(429);
    expect(res.headers.get("Retry-After")).toBe("30");
  });

  it("reports per-status counts via the status endpoint", async () => {
    const { source, key } = await seed();
    await BULK(
      bulkRequest(source.id, key.cleartext, {
        documents: [
          { externalId: "a", text: "Alpha." },
          { externalId: "b", text: "Beta." },
        ],
      }),
      { params: Promise.resolve({ id: source.id }) },
    );

    const res = await STATUS(
      new Request(`http://localhost:3001/api/sources/${source.id}/documents/status`, {
        headers: { authorization: `Bearer ${key.cleartext}` },
      }),
      { params: Promise.resolve({ id: source.id }) },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      counts: { pending: number; indexing: number; ready: number; failed: number };
      pendingTotal: number;
    };
    expect(body.counts.pending).toBe(2);
    expect(body.counts.ready).toBe(0);
  });
});

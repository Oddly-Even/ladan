/**
 * Pagination + bulk delete for `uploaded_file`:
 *   - `countUploadedFilesForCollection` + `listUploadedFilesForCollection`
 *     limit/offset cover the whole set without overlap;
 *   - `bulkDeleteUploadedFiles` removes by explicit ids and by "all except";
 *   - the `ids` selector is scoped — a foreign collection's id is ignored;
 *   - `bulkDeleteFilesCommand` writes exactly one `file.bulk_delete` audit row.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog, uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import {
  bulkDeleteUploadedFiles,
  countUploadedFilesForCollection,
  createUploadedFile,
  listUploadedFilesForCollection,
} from "@/lib/files/uploaded-files";
import { bulkDeleteFilesCommand } from "@/lib/commands/uploaded-files";
import { authzFromActor } from "@/lib/auth/authz-context";
import { closeQueueConnections } from "@/lib/queue/queues";

const DIM = 1536;
const admin = authzFromActor({ kind: "operator", userId: "u1", role: "admin" });

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, embedding_cache, provider_credential, uploaded_file, audit_log RESTART IDENTITY CASCADE`,
  );
});

async function collectionFixture(slug: string) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `${slug}-cred`,
    apiKey: `sk-test-${slug}-XXXX`,
  });
  const model = await createEmbeddingModel({
    name: `${slug}-model`,
    providerCredentialId: cred.id,
    modelName: "fake-embed-1536",
    dim: DIM,
  });
  const col = await createCollection({ slug, name: slug, embeddingModelId: model.id });
  return { col, model };
}

async function seedFiles(collectionId: string, embeddingModelId: string, n: number) {
  const ids: string[] = [];
  for (let i = 0; i < n; i++) {
    const row = await createUploadedFile({
      collectionId,
      name: `file-${i}.txt`,
      mimeType: "text/plain",
      sizeBytes: 10,
      embeddingModelId,
      storageKey: `test/${collectionId}/file-${i}`,
      contentHash: Buffer.from(`file-${i}`),
    });
    ids.push(row.id);
  }
  return ids;
}

describe("uploaded-file pagination", () => {
  it("counts and pages the whole set without overlap", async () => {
    const { col, model } = await collectionFixture("pg-col");
    const ids = await seedFiles(col.id, model.id, 5);

    expect(await countUploadedFilesForCollection("pg-col")).toBe(5);

    const page1 = await listUploadedFilesForCollection("pg-col", { limit: 2, offset: 0 });
    const page2 = await listUploadedFilesForCollection("pg-col", { limit: 2, offset: 2 });
    const page3 = await listUploadedFilesForCollection("pg-col", { limit: 2, offset: 4 });
    expect(page1).toHaveLength(2);
    expect(page2).toHaveLength(2);
    expect(page3).toHaveLength(1);

    // Union of the three pages = every id, each exactly once (tie-tolerant).
    const seen = [...page1, ...page2, ...page3].map((f) => f.id);
    expect(new Set(seen)).toEqual(new Set(ids));
    expect(seen).toHaveLength(ids.length);
  });

  it("count is 0 for an unknown slug", async () => {
    expect(await countUploadedFilesForCollection("nope")).toBe(0);
  });
});

describe("bulkDeleteUploadedFiles", () => {
  it("deletes an explicit id list", async () => {
    const { col, model } = await collectionFixture("ids-col");
    const ids = await seedFiles(col.id, model.id, 5);

    const res = await bulkDeleteUploadedFiles("ids-col", { ids: ids.slice(0, 2) });
    expect(res.deleted).toBe(2);
    expect(await countUploadedFilesForCollection("ids-col")).toBe(3);
  });

  it("deletes all except the kept ids", async () => {
    const { col, model } = await collectionFixture("all-col");
    const ids = await seedFiles(col.id, model.id, 5);
    const keep = ids[0]!;

    const res = await bulkDeleteUploadedFiles("all-col", { all: true, exceptIds: [keep] });
    expect(res.deleted).toBe(4);
    const remaining = await listUploadedFilesForCollection("all-col");
    expect(remaining.map((f) => f.id)).toEqual([keep]);
  });

  it("deletes all when exceptIds is empty", async () => {
    const { col, model } = await collectionFixture("wipe-col");
    await seedFiles(col.id, model.id, 3);
    const res = await bulkDeleteUploadedFiles("wipe-col", { all: true, exceptIds: [] });
    expect(res.deleted).toBe(3);
    expect(await countUploadedFilesForCollection("wipe-col")).toBe(0);
  });

  it("ignores ids from another collection (scope safety)", async () => {
    const a = await collectionFixture("scope-a");
    const b = await collectionFixture("scope-b");
    const aIds = await seedFiles(a.col.id, a.model.id, 2);
    const bIds = await seedFiles(b.col.id, b.model.id, 2);

    // Try to delete collection B's files via collection A's slug.
    const res = await bulkDeleteUploadedFiles("scope-a", { ids: [...aIds, ...bIds] });
    expect(res.deleted).toBe(2); // only A's files
    expect(await countUploadedFilesForCollection("scope-b")).toBe(2);
    const [stillThere] = await db.select().from(uploadedFile).where(eq(uploadedFile.id, bIds[0]!));
    expect(stillThere).toBeDefined();
  });
});

describe("bulkDeleteFilesCommand — audit", () => {
  it("writes exactly one file.bulk_delete audit row", async () => {
    const { col, model } = await collectionFixture("audit-col");
    const ids = await seedFiles(col.id, model.id, 3);

    const res = await bulkDeleteFilesCommand(admin, "audit-col", { ids });
    expect(res.deleted).toBe(3);

    const rows = await db
      .select()
      .from(auditLog)
      .where(sql`action = 'admin.collection.update'`);
    expect(rows).toHaveLength(1);
    expect(rows[0]?.params).toMatchObject({
      subtype: "file.bulk_delete",
      collectionSlug: "audit-col",
      mode: "ids",
      requested: 3,
    });
  });
});

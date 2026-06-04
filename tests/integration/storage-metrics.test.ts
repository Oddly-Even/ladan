/**
 * Verifies the platform-storage meter (Layer 2 of the cost model).
 *
 *   - trackedStats() sums size_bytes across the file tiers and counts entities.
 *   - loadStorageStats() returns a live, non-zero Postgres size and surfaces
 *     the heavy tables in its breakdown.
 *   - S3 numbers are null until a snapshot exists, then read from the latest
 *     row (the authoritative ListObjectsV2 walk runs in the worker, not here —
 *     so the read path needs no live bucket).
 *   - perCollectionStorage() attributes file bytes to the owning collection.
 */
import { sql } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db/client";
import { storageMetricSnapshot, uploadedFile } from "@/lib/db/schema";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import { closeQueueConnections } from "@/lib/queue/queues";
import { loadStorageStats } from "@/lib/storage-metrics/aggregates";
import { loadStorageSummary } from "@/lib/storage-metrics/summary";
import { perCollectionStorage, trackedStats } from "@/lib/storage-metrics/tracked-bytes";

const DIM = 1536;

afterAll(async () => {
  await closeQueueConnections();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE uploaded_file, collection, embedding_model, embedding_cache, provider_credential, storage_metric_snapshot RESTART IDENTITY CASCADE`,
  );
});

async function seedCollectionWithFiles(slug: string, sizes: number[]) {
  const cred = await createProviderCredential({
    kind: "openai",
    label: `cred-${slug}`,
    apiKey: "sk-test-XXXX",
  });
  const model = await createEmbeddingModel({
    name: `model-${slug}`,
    providerCredentialId: cred.id,
    modelName: "text-embedding-3-small",
    dim: DIM,
  });
  const col = await createCollection({
    slug,
    name: slug.toUpperCase(),
    embeddingModelId: model.id,
  });
  for (const [i, sizeBytes] of sizes.entries()) {
    await db.insert(uploadedFile).values({
      collectionId: col.id,
      name: `doc-${i}.txt`,
      mimeType: "text/plain",
      sizeBytes,
      status: "ready",
      embeddingModelId: model.id,
      storageKey: `collections/${col.id}/files/${i}/doc-${i}.txt`,
    });
  }
  return col;
}

describe("trackedStats", () => {
  it("sums size_bytes across files and counts entities", async () => {
    await seedCollectionWithFiles("c1", [100, 250]);

    const stats = await trackedStats();
    expect(stats.trackedBytes).toBe(350);
    expect(stats.fileCount).toBe(2);
    expect(stats.collectionCount).toBe(1);
  });

  it("returns zeros on an empty instance", async () => {
    const stats = await trackedStats();
    expect(stats.trackedBytes).toBe(0);
    expect(stats.fileCount).toBe(0);
    expect(stats.collectionCount).toBe(0);
  });
});

describe("perCollectionStorage", () => {
  it("attributes file bytes to the owning collection, largest-first", async () => {
    await seedCollectionWithFiles("small", [10]);
    await seedCollectionWithFiles("big", [1000, 500]);

    const rows = await perCollectionStorage();
    expect(rows).toHaveLength(2);
    expect(rows[0]?.name).toBe("BIG");
    expect(rows[0]?.fileBytes).toBe(1500);
    expect(rows[0]?.fileCount).toBe(2);
    expect(rows[1]?.name).toBe("SMALL");
    expect(rows[1]?.fileBytes).toBe(10);
  });
});

describe("loadStorageStats", () => {
  it("reports live Postgres size and the heavy tables, with S3 null pre-sweep", async () => {
    await seedCollectionWithFiles("c1", [42]);

    const stats = await loadStorageStats();
    expect(stats.dbBytes).toBeGreaterThan(0);
    expect(stats.trackedBytes).toBe(42);
    // The per-table breakdown covers the static schema tables.
    const tableNames = stats.tableSizes.map((t) => t.table);
    expect(tableNames).toContain("uploaded_file");
    expect(tableNames).toContain("embedding_cache");
    // ...and collapses into the five operator-facing categories.
    expect(stats.categorySizes.map((c) => c.category).sort()).toEqual([
      "content",
      "crawl",
      "files",
      "system",
      "vectors",
    ]);
    // No sweep has run yet.
    expect(stats.s3Bytes).toBeNull();
    expect(stats.s3ObjectCount).toBeNull();
    expect(stats.measuredAt).toBeNull();
  });

  it("reads the authoritative S3 figures from the latest snapshot", async () => {
    await db.insert(storageMetricSnapshot).values([
      {
        ts: new Date("2026-06-01T00:00:00Z"),
        dbBytes: 1,
        s3Bytes: 111,
        s3ObjectCount: 5,
        trackedBytes: 0,
        fileCount: 0,
        chunkCount: 0,
        embeddingCacheRows: 0,
        collectionCount: 0,
        tableSizes: [],
      },
      {
        ts: new Date("2026-06-02T00:00:00Z"),
        dbBytes: 2,
        s3Bytes: 999,
        s3ObjectCount: 7,
        trackedBytes: 0,
        fileCount: 0,
        chunkCount: 0,
        embeddingCacheRows: 0,
        collectionCount: 0,
        tableSizes: [],
      },
    ]);

    const stats = await loadStorageStats();
    // Latest snapshot wins (2026-06-02), not the older one.
    expect(stats.s3Bytes).toBe(999);
    expect(stats.s3ObjectCount).toBe(7);
    expect(stats.measuredAt).toBe("2026-06-02T00:00:00.000Z");
  });
});

describe("loadStorageSummary", () => {
  it("splits the database and file tiers, with the snapshot growth series", async () => {
    await seedCollectionWithFiles("c1", [42]);
    await db.insert(storageMetricSnapshot).values([
      {
        ts: new Date("2026-06-01T00:00:00Z"),
        dbBytes: 100,
        s3Bytes: 111,
        s3ObjectCount: 5,
        trackedBytes: 10,
        fileCount: 1,
        chunkCount: 0,
        embeddingCacheRows: 0,
        collectionCount: 0,
        tableSizes: [],
      },
      {
        ts: new Date("2026-06-02T00:00:00Z"),
        dbBytes: 200,
        s3Bytes: 999,
        s3ObjectCount: 7,
        trackedBytes: 50,
        fileCount: 1,
        chunkCount: 0,
        embeddingCacheRows: 0,
        collectionCount: 0,
        tableSizes: [],
      },
    ]);

    const summary = await loadStorageSummary();
    // Live tracked file footprint + count.
    expect(summary.fileBytes).toBe(42);
    expect(summary.fileCount).toBe(1);
    // Live DB size is non-zero, and the two tiers reconcile to the total.
    expect(summary.dbBytes).toBeGreaterThan(0);
    expect(summary.totalBytes).toBe(summary.dbBytes + summary.fileBytes);
    // db + tracked files per snapshot, oldest→newest.
    expect(summary.trend).toEqual([110, 250]);
  });

  it("returns a live total with no trend before the first sweep", async () => {
    const summary = await loadStorageSummary();
    expect(summary.totalBytes).toBeGreaterThan(0);
    expect(summary.totalBytes).toBe(summary.dbBytes + summary.fileBytes);
    expect(summary.trend).toEqual([]);
    // No files uploaded yet on this instance.
    expect(summary.fileBytes).toBe(0);
    expect(summary.fileCount).toBe(0);
  });
});

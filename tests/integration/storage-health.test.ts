/**
 * New /usage introspection: Postgres runtime health, disk-capacity projection,
 * and per-collection vector (ce_*) attribution. Verifies the live catalog/stat
 * SQL is valid against the real DB and that the attribution + capacity math hold.
 */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { _resetConfigCache } from "@/lib/config";
import { databaseHealth } from "@/lib/storage-metrics/db-health";
import { loadStorageGrowth } from "@/lib/storage-metrics/growth";
import { perCollectionStorage } from "@/lib/storage-metrics/tracked-bytes";
import { createProviderCredential } from "@/lib/providers/credentials";
import { createEmbeddingModel } from "@/lib/providers/embedding-models";
import { createCollection } from "@/lib/providers/collections";
import {
  ensureDerivedTable,
  ensureDerivedIndex,
  dropDerivedTable,
  type DerivedKey,
} from "@/lib/db/chunk-embedding-tables";

const DIM = 1536;

afterAll(async () => {
  delete process.env.STORAGE_DISK_CAPACITY_BYTES;
  delete process.env.STORAGE_DISK_STATFS_PATH;
  _resetConfigCache();
});

beforeEach(async () => {
  await db.execute(
    sql`TRUNCATE collection, embedding_model, provider_credential, uploaded_file, source_document, storage_metric_snapshot RESTART IDENTITY CASCADE`,
  );
});

describe("database health", () => {
  it("returns valid cache-hit / connection / index stats", async () => {
    const h = await databaseHealth();
    expect(h.maxConnections).toBeGreaterThan(0);
    expect(h.connections).toBeGreaterThanOrEqual(1);
    expect(h.deadTuples).toBeGreaterThanOrEqual(0);
    for (const r of [h.heapHitRatio, h.indexHitRatio]) {
      if (r !== null) {
        expect(r).toBeGreaterThanOrEqual(0);
        expect(r).toBeLessThanOrEqual(1);
      }
    }
    expect(Array.isArray(h.topIndexes)).toBe(true);
  });
});

describe("disk-capacity projection", () => {
  it("computes pctUsed against the configured capacity (no snapshots → no rate)", async () => {
    process.env.STORAGE_DISK_CAPACITY_BYTES = "1000";
    _resetConfigCache();
    const g = await loadStorageGrowth(250);
    expect(g.capacityBytes).toBe(1000);
    expect(g.pctUsed).toBeCloseTo(0.25, 5);
    expect(g.bytesPerDay).toBeNull(); // <2 snapshots
    expect(g.daysToFull).toBeNull();
  });

  it("reports no capacity when unset", async () => {
    delete process.env.STORAGE_DISK_CAPACITY_BYTES;
    delete process.env.STORAGE_DISK_STATFS_PATH;
    _resetConfigCache();
    const g = await loadStorageGrowth(250);
    expect(g.capacityBytes).toBeNull();
    expect(g.pctUsed).toBeNull();
    expect(g.source).toBe("none");
  });

  it("uses real statfs of a mounted path when configured", async () => {
    delete process.env.STORAGE_DISK_CAPACITY_BYTES;
    process.env.STORAGE_DISK_STATFS_PATH = "/"; // any real path → its filesystem
    _resetConfigCache();
    const g = await loadStorageGrowth(250);
    expect(g.source).toBe("disk");
    expect(g.capacityBytes).toBeGreaterThan(0);
    expect(g.freeBytes).toBeGreaterThan(0);
    expect(g.usedBytes).toBeGreaterThanOrEqual(0);
    expect(g.pctUsed).toBeGreaterThanOrEqual(0);
    expect(g.pctUsed).toBeLessThanOrEqual(1);
  });
});

describe("per-collection vector attribution", () => {
  it("attributes a collection's ce_* table size to it", async () => {
    const cred = await createProviderCredential({ kind: "openai", label: "x", apiKey: "sk-XXXX" });
    const model = await createEmbeddingModel({
      name: "m",
      providerCredentialId: cred.id,
      modelName: "text-embedding-3-small",
      dim: DIM,
    });
    const c = await createCollection({ slug: "vec", name: "Vec", embeddingModelId: model.id });
    const key: DerivedKey = { collectionId: c.id, modelKey: model.seq, dim: DIM, type: "web_page" };
    await ensureDerivedTable(key);
    await ensureDerivedIndex(key);

    try {
      const rows = await perCollectionStorage();
      const row = rows.find((r) => r.collectionId === c.id);
      expect(row).toBeDefined();
      // The table + its HNSW index occupy at least one page each.
      expect(row!.vectorBytes).toBeGreaterThan(0);
    } finally {
      await dropDerivedTable(key);
    }
  });
});

/**
 * The `/usage` page collapses raw Postgres table names into plain-language
 * categories so non-technical operators read "Vector embeddings", not
 * `ce_56c9f11476eb_1_1024_w`. Verifies the mapping + aggregation.
 */
import { describe, expect, it } from "vitest";

import { categorizeTables } from "@/lib/storage-metrics/categories";

describe("categorizeTables", () => {
  it("buckets vector tiers (ce_* + embedding_cache) together, largest-first", () => {
    const result = categorizeTables([
      { table: "ce_56c9f11476eb_1_1024_w", bytes: 100 },
      { table: "embedding_cache", bytes: 50 },
      { table: "chunk", bytes: 40 },
      { table: "uploaded_file", bytes: 10 },
      { table: "crawl_run_page", bytes: 5 },
      { table: "audit_log", bytes: 3 },
      { table: "embedding_model", bytes: 1 },
    ]);

    const by = Object.fromEntries(result.map((r) => [r.category, r.bytes]));
    expect(by.vectors).toBe(150); // ce_* + embedding_cache
    expect(by.content).toBe(40); // chunk
    expect(by.files).toBe(10); // uploaded_file
    expect(by.crawl).toBe(5); // crawl_run_page
    expect(by.system).toBe(4); // audit_log + embedding_model (registry + logs)

    // Sorted descending and never leaks a raw table name.
    expect(result[0]?.category).toBe("vectors");
    expect(result.map((r) => r.bytes)).toEqual([150, 40, 10, 5, 4]);
  });

  it("returns all five categories (zero-filled) on an empty instance", () => {
    const result = categorizeTables([]);
    expect(result).toHaveLength(5);
    expect(result.every((r) => r.bytes === 0)).toBe(true);
  });
});

/**
 * Derived-table HNSW indexing across pgvector's 2000-dim boundary.
 *
 * pgvector caps an HNSW index on `vector` at 2000 dims; a 3072-dim model (e.g.
 * google/gemini-embedding-2, OpenAI text-embedding-3-large) must index through a
 * `halfvec` cast instead, and the kNN query must cast to match or the index is
 * not used. Regression guard: a 3072-dim derived table used to fail its
 * `CREATE INDEX ... USING hnsw (embedding vector_cosine_ops)` at reconcile,
 * leaving the table empty and search dead.
 */
import { afterAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  ensureDerivedTable,
  ensureDerivedIndex,
  dropDerivedTable,
  cosineKnnDistance,
  type DerivedKey,
} from "@/lib/db/chunk-embedding-tables";

const COLLECTION = "00000000-0000-4000-8000-0000000000aa";

function keyFor(dim: number): DerivedKey {
  return { collectionId: COLLECTION, modelKey: 1, dim, type: "web_page" };
}

async function indexDef(name: string): Promise<string> {
  const rows = (await db.execute(
    sql`SELECT indexdef FROM pg_indexes WHERE indexname = ${name + "_hnsw"}`,
  )) as unknown as { indexdef: string }[];
  return rows[0]?.indexdef ?? "";
}

afterAll(async () => {
  await dropDerivedTable(keyFor(1536));
  await dropDerivedTable(keyFor(3072));
});

describe("derived-table HNSW index across the 2000-dim boundary", () => {
  it("indexes a <=2000-dim table on plain vector", async () => {
    const key = keyFor(1536);
    await dropDerivedTable(key);
    const name = await ensureDerivedTable(key);
    await ensureDerivedIndex(key);
    expect(await indexDef(name)).toContain("hnsw (embedding vector_cosine_ops)");
  });

  it("indexes a >2000-dim table on a halfvec cast (would fail on plain vector)", async () => {
    const key = keyFor(3072);
    await dropDerivedTable(key);
    const name = await ensureDerivedTable(key);
    // Throws on the old path: "column cannot have more than 2000 dimensions".
    await ensureDerivedIndex(key);
    const def = await indexDef(name);
    expect(def).toContain("halfvec(3072)");
    expect(def).toContain("halfvec_cosine_ops");
  });

  it("runs a kNN through the halfvec query path without error", async () => {
    const key = keyFor(3072);
    const name = await ensureDerivedTable(key);
    const literal = "[" + Array.from({ length: 3072 }, () => 0.1).join(",") + "]";
    const dist = cosineKnnDistance(sql`d.embedding`, literal, 3072);
    // Empty table: proves the casted SQL is valid (the failure mode was a query
    // that didn't match the index expression), not result correctness.
    const rows = (await db.execute(
      sql`SELECT d.chunk_id FROM ${sql.raw(`"${name}"`)} d ORDER BY ${dist} ASC LIMIT 1`,
    )) as unknown as unknown[];
    expect(rows.length).toBe(0);
  });
});

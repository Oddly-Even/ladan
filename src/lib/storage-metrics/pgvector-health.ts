/**
 * Tier-2 vector-index introspection for the storage page's "Vektorindex" card:
 * an approximate live vector count, how many `ce_*` derived tables exist, and
 * the ANN index method actually in use (read off the index name suffix the
 * builder stamps — `ce_…_hnsw`). Cheap: planner row estimates + a catalog scan,
 * no `COUNT(*)` over the vector tables.
 *
 * `reltuples` is the planner's row estimate, refreshed by ANALYZE/autovacuum.
 * It is `-1` for a never-analyzed table, so it is clamped to 0. Good enough for
 * an operator headline ("1,9 M vektorer"); the exact count is not needed.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";

export type VectorIndexStats = {
  /** Approximate total vectors across all `ce_*` Tier-2 tables (planner estimate). */
  vectorCount: number;
  /** How many `ce_*` derived tables physically exist. */
  tableCount: number;
  /** ANN method in use ("hnsw" | "ivfflat"), or null when no vector index exists. */
  indexType: string | null;
};

export async function vectorIndexStats(): Promise<VectorIndexStats> {
  const [tables, indexes] = await Promise.all([
    db.execute(sql`
      SELECT COALESCE(SUM(GREATEST(c.reltuples, 0)), 0)::bigint AS rows,
             COUNT(*)::int AS n
      FROM pg_class c
      JOIN pg_namespace ns ON ns.oid = c.relnamespace
      WHERE ns.nspname = 'public' AND c.relkind = 'r' AND c.relname LIKE 'ce_%'
    `) as unknown as Promise<{ rows: string; n: number }[]>,
    db.execute(sql`
      SELECT c.relname AS name
      FROM pg_class c
      JOIN pg_namespace ns ON ns.oid = c.relnamespace
      WHERE ns.nspname = 'public' AND c.relkind = 'i' AND c.relname LIKE 'ce_%'
    `) as unknown as Promise<{ name: string }[]>,
  ]);

  let indexType: string | null = null;
  for (const r of indexes) {
    const m = r.name.match(/_(hnsw|ivfflat)$/);
    if (m) {
      indexType = m[1] ?? null;
      break;
    }
  }

  return {
    vectorCount: Number(tables[0]?.rows ?? 0),
    tableCount: tables[0]?.n ?? 0,
    indexType,
  };
}

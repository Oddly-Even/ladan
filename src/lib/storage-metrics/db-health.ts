/**
 * Postgres runtime-health introspection for the operator `/usage` page: buffer
 * cache-hit ratios (the leading indicator of retrieval latency once the hot
 * HNSW indexes outgrow shared_buffers + page cache), connection saturation, the
 * largest indexes with their scan counts (the `ce_*` halfvec HNSW indexes are
 * the heaviest, after the vectors themselves), and dead-tuple/vacuum state.
 *
 * All catalog / cumulative-stat lookups — cheap enough to run on the request
 * path alongside the size queries in `./db-size`.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";

export type IndexStat = { table: string; index: string; bytes: number; scans: number };

export type DatabaseHealth = {
  /** heap buffer cache-hit ratio 0..1 (null before any read). */
  heapHitRatio: number | null;
  /** index buffer cache-hit ratio 0..1. */
  indexHitRatio: number | null;
  connections: number;
  maxConnections: number;
  deadTuples: number;
  liveTuples: number;
  /** Largest user indexes, biggest-first, with how often the planner used each. */
  topIndexes: IndexStat[];
};

const ratio = (hit: number, read: number): number | null =>
  hit + read === 0 ? null : hit / (hit + read);

/**
 * Whether this Postgres is a read replica (in WAL recovery) rather than the
 * writable primary. One cheap catalog call — feeds the "WAL ok" line on the
 * storage page's PostgreSQL card. A single-instance deployment is never in
 * recovery, so `inRecovery: false` is the healthy steady state.
 */
export async function walStatus(): Promise<{ inRecovery: boolean }> {
  const rows = (await db.execute(sql`
    SELECT pg_is_in_recovery() AS in_recovery
  `)) as unknown as { in_recovery: boolean }[];
  return { inRecovery: rows[0]?.in_recovery ?? false };
}

/** Heap buffer cache-hit ratio alone (one query) — for the dashboard summary,
 *  which doesn't need the full `databaseHealth` breakdown. */
export async function heapCacheHitRatio(): Promise<number | null> {
  const rows = (await db.execute(sql`
    SELECT COALESCE(sum(heap_blks_hit),0)::bigint AS hit,
           COALESCE(sum(heap_blks_read),0)::bigint AS read
    FROM pg_statio_user_tables
  `)) as unknown as { hit: string; read: string }[];
  const r = rows[0];
  return r ? ratio(Number(r.hit), Number(r.read)) : null;
}

export async function databaseHealth(topIndexLimit = 10): Promise<DatabaseHealth> {
  const [io, conns, tuples, indexes] = await Promise.all([
    db.execute(sql`
      SELECT COALESCE(sum(heap_blks_hit),0)::bigint AS hh,
             COALESCE(sum(heap_blks_read),0)::bigint AS hr,
             COALESCE(sum(idx_blks_hit),0)::bigint  AS ih,
             COALESCE(sum(idx_blks_read),0)::bigint AS ir
      FROM pg_statio_user_tables
    `) as unknown as Promise<{ hh: string; hr: string; ih: string; ir: string }[]>,
    db.execute(sql`
      SELECT (SELECT count(*) FROM pg_stat_activity)::int AS conns,
             current_setting('max_connections')::int AS max_conns
    `) as unknown as Promise<{ conns: number; max_conns: number }[]>,
    db.execute(sql`
      SELECT COALESCE(sum(n_dead_tup),0)::bigint AS dead,
             COALESCE(sum(n_live_tup),0)::bigint AS live
      FROM pg_stat_user_tables
    `) as unknown as Promise<{ dead: string; live: string }[]>,
    db.execute(sql`
      SELECT relname AS table, indexrelname AS index,
             pg_relation_size(indexrelid)::bigint AS bytes,
             idx_scan::bigint AS scans
      FROM pg_stat_user_indexes
      ORDER BY pg_relation_size(indexrelid) DESC
      LIMIT ${topIndexLimit}
    `) as unknown as Promise<{ table: string; index: string; bytes: string; scans: string }[]>,
  ]);

  const i = io[0];
  return {
    heapHitRatio: i ? ratio(Number(i.hh), Number(i.hr)) : null,
    indexHitRatio: i ? ratio(Number(i.ih), Number(i.ir)) : null,
    connections: conns[0]?.conns ?? 0,
    maxConnections: conns[0]?.max_conns ?? 0,
    deadTuples: Number(tuples[0]?.dead ?? 0),
    liveTuples: Number(tuples[0]?.live ?? 0),
    topIndexes: indexes.map((r) => ({
      table: r.table,
      index: r.index,
      bytes: Number(r.bytes),
      scans: Number(r.scans),
    })),
  };
}

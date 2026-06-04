/**
 * Postgres size introspection for the platform-storage meter.
 *
 * Cheap and instant (catalog lookups), so these run live on the request path
 * as well as in the `storage-sweep` worker job. `pg_total_relation_size`
 * includes the table heap, TOAST, and all indexes — which is what matters for
 * the heavy consumers (`embedding_cache`, `chunk`, and the dynamic `ce_*`
 * vector tables with their HNSW indexes).
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";

export type TableSize = { table: string; bytes: number };

/** Total on-disk size of the current database, in bytes. */
export async function databaseBytes(): Promise<number> {
  const rows = (await db.execute(
    sql`SELECT pg_database_size(current_database())::bigint AS bytes`,
  )) as unknown as { bytes: string }[];
  return Number(rows[0]?.bytes ?? 0);
}

/**
 * Per-table total size (heap + TOAST + indexes), largest-first. Covers both
 * the static schema tables and the runtime-provisioned `ce_*` vector tables —
 * everything in the `public` schema that is an ordinary table.
 */
export async function tableSizes(): Promise<TableSize[]> {
  const rows = (await db.execute(sql`
    SELECT c.relname AS table,
           pg_total_relation_size(c.oid)::bigint AS bytes
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind = 'r'
    ORDER BY pg_total_relation_size(c.oid) DESC
  `)) as unknown as { table: string; bytes: string }[];
  return rows.map((r) => ({ table: r.table, bytes: Number(r.bytes) }));
}

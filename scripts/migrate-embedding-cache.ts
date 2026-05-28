/**
 * One-time migration from the legacy `chunk_embedding_{dim}` tables to the
 * two-tier store. Salvages existing vectors into the Tier-1 `embedding_cache`
 * (NO re-embedding — we already have the vectors), enqueues a reconcile for
 * every collection so the Tier-2 derived tables get built from the cache, then
 * drops the legacy tables.
 *
 * Idempotent: cache inserts use ON CONFLICT DO NOTHING and the legacy-table
 * discovery is a no-op once they're dropped. `page.type` is backfilled by the
 * Drizzle migration; this script only moves vectors + triggers reconcile.
 *
 * Run once per deployment after `bun run db:migrate`:
 *   bun run scripts/migrate-embedding-cache.ts
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection } from "@/lib/db/schema";
import { enqueueReconcileForCollections } from "@/lib/reconcile/enqueue";
import { closeReconcileQueueConnections } from "@/lib/queue/reconcile-queue";
import { logger } from "@/lib/logger";

async function main() {
  // Discover legacy per-dim tables.
  const legacy = (await db.execute(
    sql`SELECT table_name FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name ~ '^chunk_embedding_[0-9]+$'`,
  )) as unknown as { table_name: string }[];

  logger.info({ count: legacy.length }, "legacy chunk_embedding tables found");

  for (const { table_name } of legacy) {
    // Salvage: hash(passage_prefix || chunk.text) keyed by the model's seq.
    // pgcrypto `digest` is created by the initial migration.
    const inserted = await db.execute(sql`
      INSERT INTO embedding_cache (model_key, content_hash, embedding, dim)
      SELECT em.seq,
             digest(em.passage_prefix || c.text, 'sha256'),
             e.embedding::real[],
             em.dim
      FROM ${sql.raw(`"${table_name}"`)} e
      JOIN chunk c ON c.id = e.chunk_id
      JOIN embedding_model em ON em.id = e.embedding_model_id
      ON CONFLICT (model_key, content_hash) DO NOTHING
    `);
    logger.info(
      { table: table_name, inserted: (inserted as unknown as unknown[]).length },
      "salvaged",
    );
  }

  // Build Tier-2 for every collection from the now-populated cache.
  const cols = await db.select({ id: collection.id }).from(collection);
  await enqueueReconcileForCollections(cols.map((c) => c.id));
  logger.info({ collections: cols.length }, "enqueued reconcile");

  // Hard-remove the legacy tables.
  for (const { table_name } of legacy) {
    await db.execute(sql.raw(`DROP TABLE IF EXISTS "${table_name}"`));
    logger.info({ table: table_name }, "dropped legacy table");
  }

  await closeReconcileQueueConnections();
  logger.info("done");
}

main().then(
  () => process.exit(0),
  (err) => {
    logger.error({ err: err instanceof Error ? err.message : err }, "migration failed");
    process.exit(1);
  },
);

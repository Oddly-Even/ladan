/**
 * Tier-1 `embedding_cache` orphan purge — the cache counterpart of the Tier-2
 * reconcile. Cache rows deliberately have no FK to chunks (they are
 * content-addressed and shared), so deleting a page/document/file leaves its
 * vectors behind. This job deletes every cache row no longer referenced by any
 * chunk so that erased content's embeddings do not persist indefinitely.
 *
 * Liveness criterion: a row `(model_key, content_hash)` is referenced iff some
 * chunk under that model hashes to it — `digest(passage_prefix ‖ chunk.text,
 * 'sha256')`, the exact hash `embedAllCached` wrote at ingest (the same
 * recompute `desiredSetSql` in reconcile-tuple.ts relies on). Query embeddings
 * are never cached, so chunks are the complete reference set.
 *
 * The `created_at` grace window makes the purge race-free without locks:
 * ingest and the embedding-migration engine both write the cache row BEFORE
 * the chunk row commits, so a young row may look orphaned while its chunk is
 * in flight. A purged-but-needed row is self-healing anyway (reconcile
 * re-enqueues on miss, the next ingest re-embeds), the window just avoids
 * paying for the re-embed.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { embeddingModel } from "@/lib/db/schema";
import { loadConfig } from "@/lib/config";

export type PurgeEmbeddingCacheResult = {
  /** Rows deleted because their model_key no longer names a registered model. */
  deletedDeadModels: number;
  /** Rows deleted because no chunk under their model references them anymore. */
  deletedUnreferenced: number;
};

export async function purgeOrphanedEmbeddingCache(
  opts: { minAgeHours?: number } = {},
): Promise<PurgeEmbeddingCacheResult> {
  const minAgeHours = opts.minAgeHours ?? loadConfig().EMBEDDING_CACHE_PURGE_MIN_AGE_HOURS;
  const cutoff = sql`now() - make_interval(hours => ${minAgeHours})`;

  // Rows under a hard-deleted model: nothing can ever look them up again
  // (model_key is the model's stable seq and seqs are never reused).
  const deadRows = (await db.execute(sql`
    DELETE FROM embedding_cache ec
    WHERE ec.created_at < ${cutoff}
      AND NOT EXISTS (SELECT 1 FROM embedding_model m WHERE m.seq = ec.model_key)
    RETURNING ec.model_key
  `)) as unknown as unknown[];

  // Per registered model: anti-join against the recomputed chunk hashes.
  // One statement per model bounds each scan to that model's chunks; NOT
  // EXISTS plans as a hash anti-join (house style, see reconcile-tuple.ts).
  const models = await db
    .select({
      id: embeddingModel.id,
      seq: embeddingModel.seq,
      passagePrefix: embeddingModel.passagePrefix,
    })
    .from(embeddingModel);

  let deletedUnreferenced = 0;
  for (const model of models) {
    const rows = (await db.execute(sql`
      DELETE FROM embedding_cache ec
      WHERE ec.model_key = ${model.seq}
        AND ec.created_at < ${cutoff}
        AND NOT EXISTS (
          SELECT 1 FROM chunk c
          WHERE c.embedding_model_id = ${model.id}::uuid
            AND digest(${model.passagePrefix} || c.text, 'sha256') = ec.content_hash
        )
      RETURNING ec.model_key
    `)) as unknown as unknown[];
    deletedUnreferenced += rows.length;
  }

  return { deletedDeadModels: deadRows.length, deletedUnreferenced };
}

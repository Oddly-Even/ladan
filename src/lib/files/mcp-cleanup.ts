/**
 * TTL cleanup for MCP-owned uploaded files. Run by the file-ingest worker
 * on a recurring schedule (see `scheduleMcpCleanup` + the dispatch arm in
 * `src/workers/file-ingest.ts`).
 *
 * Pure-DB approach: SELECT a batch of expired rows, S3-delete each, then
 * DELETE the rows (cascading chunks + per-dim embeddings via FK). Idempotent
 * — running the function twice produces the same result; a parallel run on
 * a second worker just sees zero rows after the first finishes.
 */
import { and, isNotNull, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { uuidArrayLiteral } from "@/lib/db/uuid-array";
import { uploadedFile, workspace } from "@/lib/db/schema";
import { cleanupExpiredTasks } from "@/lib/tasks/store";
import { s3Storage } from "./storage";
import { deleteAssetObjects, assetStorageKeysForFiles } from "./asset-store";
import { logger } from "@/lib/logger";

export type CleanupResult = {
  /** Rows deleted from `uploaded_file`. */
  purged: number;
  /** S3 objects we tried to delete; some may have failed (logged + counted in `s3Errors`). */
  s3Attempts: number;
  s3Errors: number;
};

const DEFAULT_BATCH = 200;

export async function cleanupExpiredMcpFiles(
  opts: { batchSize?: number; now?: Date } = {},
): Promise<CleanupResult> {
  const batchSize = opts.batchSize ?? DEFAULT_BATCH;
  const now = opts.now ?? new Date();
  const result: CleanupResult = { purged: 0, s3Attempts: 0, s3Errors: 0 };

  // Repeat until a pass returns < batchSize — the queue scheduler runs us
  // periodically, but one tick should drain any reasonable backlog. Caps
  // total work so a misconfigured scheduler can't OOM under massive backlog.
  let safetyCap = 50;
  while (safetyCap-- > 0) {
    const rows = await db
      .select({ id: uploadedFile.id, storageKey: uploadedFile.storageKey })
      .from(uploadedFile)
      .where(and(isNotNull(uploadedFile.expiresAt), lt(uploadedFile.expiresAt, now)))
      .limit(batchSize);
    if (rows.length === 0) break;

    const ids = rows.map((r) => r.id);

    // Image assets cascade-delete with the row; remove their S3 objects too
    // (keys captured before the DELETE below removes the file_asset rows).
    await deleteAssetObjects(await assetStorageKeysForFiles(ids));

    for (const r of rows) {
      result.s3Attempts++;
      try {
        await s3Storage().delete(r.storageKey);
      } catch (err) {
        result.s3Errors++;
        logger.warn(
          { err: err instanceof Error ? err.message : err, storageKey: r.storageKey },
          "mcp cleanup: s3 delete failed; will retry the row delete anyway (orphan bounded)",
        );
      }
    }

    await db.execute(
      sql`DELETE FROM ${uploadedFile} WHERE id = ANY(${sql.raw(uuidArrayLiteral(ids))})`,
    );
    result.purged += rows.length;

    if (rows.length < batchSize) break;
  }

  // Reap expired workspace handles. Files carry their own expires_at (above),
  // so a workspace delete never strands live files — the idle TTL refreshes on
  // every use, making an expired workspace one whose files are gone or going.
  await db.delete(workspace).where(lt(workspace.expiresAt, now));
  // Same sweep for expired task handles (status is computed on read, so an
  // expired task row carries no state worth keeping).
  await cleanupExpiredTasks(now);

  if (result.purged > 0 || result.s3Errors > 0) {
    logger.info(result, "mcp cleanup pass complete");
  }
  return result;
}

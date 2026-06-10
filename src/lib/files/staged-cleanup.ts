/**
 * TTL cleanup for the staging tier (`staged_file`). Run by the file-ingest
 * worker on a recurring schedule (see `scheduleStagedCleanup` + the
 * dispatch arm in `src/workers/file-ingest.ts`).
 *
 * Mirror of `cleanupExpiredMcpFiles` but against `staged_file`. Staging rows
 * are normally consumed by `ingest_urls` (immediate delete); this catches
 * rows that never got consumed (host upload abandoned, chat closed before
 * the LLM ingested, etc.).
 */
import { lt, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { uuidArrayLiteral } from "@/lib/db/uuid-array";
import { stagedFile } from "@/lib/db/schema";
import { s3Storage } from "./storage";
import { logger } from "@/lib/logger";

export type StagedCleanupResult = {
  purged: number;
  s3Attempts: number;
  s3Errors: number;
};

const DEFAULT_BATCH = 200;

export async function cleanupExpiredStagedFiles(
  opts: { batchSize?: number; now?: Date } = {},
): Promise<StagedCleanupResult> {
  const batchSize = opts.batchSize ?? DEFAULT_BATCH;
  const now = opts.now ?? new Date();
  const result: StagedCleanupResult = { purged: 0, s3Attempts: 0, s3Errors: 0 };

  let safetyCap = 50;
  while (safetyCap-- > 0) {
    const rows = await db
      .select({ id: stagedFile.id, storageKey: stagedFile.storageKey })
      .from(stagedFile)
      .where(lt(stagedFile.expiresAt, now))
      .limit(batchSize);
    if (rows.length === 0) break;

    for (const r of rows) {
      result.s3Attempts++;
      try {
        await s3Storage().delete(r.storageKey);
      } catch (err) {
        result.s3Errors++;
        logger.warn(
          { err: err instanceof Error ? err.message : err, storageKey: r.storageKey },
          "staged cleanup: s3 delete failed; row delete proceeds (orphan bounded)",
        );
      }
    }

    const ids = rows.map((r) => r.id);
    await db.execute(
      sql`DELETE FROM ${stagedFile} WHERE id = ANY(${sql.raw(uuidArrayLiteral(ids))})`,
    );
    result.purged += rows.length;

    if (rows.length < batchSize) break;
  }

  if (result.purged > 0 || result.s3Errors > 0) {
    logger.info(result, "staged cleanup pass complete");
  }
  return result;
}

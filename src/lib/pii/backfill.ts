/**
 * One-time backfill of `source_document.pii_counts` for rows written before
 * the ingest scan existed (`pii_counts IS NULL` is the cursor). Idempotent and
 * restartable: each batch is claimed by the NULL filter, so a crashed run
 * resumes where it stopped. New writes scan inline at upsert, so this never
 * needs to run twice.
 */
import { eq, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { sourceDocument } from "@/lib/db/schema";
import { scanPii } from "./scan";

const BATCH_SIZE = 500;

export type PiiBackfillResult = {
  scanned: number;
  /** Documents where the scan found at least one kind. */
  flagged: number;
};

export async function backfillPiiCounts(
  opts: { batchSize?: number; onBatch?: (progress: PiiBackfillResult) => void } = {},
): Promise<PiiBackfillResult> {
  const batchSize = opts.batchSize ?? BATCH_SIZE;
  let scanned = 0;
  let flagged = 0;

  for (;;) {
    const rows = await db
      .select({ id: sourceDocument.id, rawText: sourceDocument.rawText })
      .from(sourceDocument)
      .where(isNull(sourceDocument.piiCounts))
      .orderBy(sql`${sourceDocument.createdAt}`)
      .limit(batchSize);
    if (rows.length === 0) break;

    const now = new Date();
    for (const row of rows) {
      const counts = scanPii(row.rawText);
      await db
        .update(sourceDocument)
        .set({ piiCounts: counts, piiScannedAt: now })
        .where(eq(sourceDocument.id, row.id));
      scanned += 1;
      if (Object.keys(counts).length > 0) flagged += 1;
    }
    opts.onBatch?.({ scanned, flagged });
  }

  return { scanned, flagged };
}

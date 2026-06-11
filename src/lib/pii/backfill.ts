/**
 * Backfill of `source_document.pii_counts` / `pii_matches` for rows written
 * before the ingest scan (or before the matches register) existed —
 * `pii_matches IS NULL` is the cursor, so rows scanned under the counts-only
 * scheme get their register entry too. Idempotent and restartable: each batch
 * is claimed by the NULL filter, so a crashed run resumes where it stopped.
 * New writes scan inline at upsert, so once every row has matches this never
 * needs to run again.
 */
import { eq, isNull, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { sourceDocument } from "@/lib/db/schema";
import { piiColumns } from "./scan";
import { getPiiSafeSet } from "./safe-list";

const BATCH_SIZE = 500;

export type PiiBackfillResult = {
  scanned: number;
  /** Documents where the scan found at least one non-safe kind. */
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
      .where(isNull(sourceDocument.piiMatches))
      .orderBy(sql`${sourceDocument.createdAt}`)
      .limit(batchSize);
    if (rows.length === 0) break;

    // Per batch, not per run — the TTL cache makes this nearly free and a
    // long backfill picks up safe-list edits made while it runs.
    const safe = await getPiiSafeSet();
    for (const row of rows) {
      const pii = piiColumns(row.rawText, safe);
      await db.update(sourceDocument).set(pii).where(eq(sourceDocument.id, row.id));
      scanned += 1;
      if (Object.keys(pii.piiCounts).length > 0) flagged += 1;
    }
    opts.onBatch?.({ scanned, flagged });
  }

  return { scanned, flagged };
}

/** How many rows the next backfill pass would scan — backs the operator UI. */
export async function countStaleBackfillRows(): Promise<number> {
  const [row] = await db
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(sourceDocument)
    .where(isNull(sourceDocument.piiMatches));
  return row?.count ?? 0;
}

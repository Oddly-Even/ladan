/**
 * Read-side counts for the storage page's "Driftåtgärder" panel. The mutating
 * recovery itself lives in `@/lib/queue/refresh-sweep` (`recoverOrphanedRuns` +
 * `recoverStaleFiles`, also run automatically every minute); this is the cheap
 * pre-count so the operator sees how many stuck items the "Rensa" action would
 * recover before they trigger it. The cutoffs are imported from the sweep so
 * the count and the action can never disagree.
 */
import { and, eq, lte, or, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { crawlRun, uploadedFile } from "@/lib/db/schema";
import {
  ORPHAN_QUEUED_CEILING_MS,
  ORPHAN_RUNNING_CEILING_MS,
  STALE_FILE_CEILING_MS,
} from "@/lib/queue/refresh-sweep";

/**
 * How many stuck crawl runs + stale upload jobs the recovery sweep would mark
 * failed right now — the count behind the "Rensa {n}" button.
 */
export async function countRecoverableOrphans(): Promise<number> {
  const now = Date.now();
  const runningCutoff = new Date(now - ORPHAN_RUNNING_CEILING_MS);
  const queuedCutoff = new Date(now - ORPHAN_QUEUED_CEILING_MS);
  const fileCutoff = new Date(now - STALE_FILE_CEILING_MS);

  const [runs, files] = await Promise.all([
    db
      .select({ n: sql<number>`COUNT(*)::int` })
      .from(crawlRun)
      .where(
        or(
          and(eq(crawlRun.status, "running"), lte(crawlRun.startedAt, runningCutoff)),
          and(eq(crawlRun.status, "queued"), lte(crawlRun.createdAt, queuedCutoff)),
        ),
      ),
    db
      .select({ n: sql<number>`COUNT(*)::int` })
      .from(uploadedFile)
      .where(
        and(
          or(eq(uploadedFile.status, "processing"), eq(uploadedFile.status, "queued")),
          lte(uploadedFile.createdAt, fileCutoff),
        ),
      ),
  ]);

  return Number(runs[0]?.n ?? 0) + Number(files[0]?.n ?? 0);
}

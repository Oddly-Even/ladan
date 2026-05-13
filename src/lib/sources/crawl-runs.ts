/**
 * Service layer for crawl_run. `enqueueRun` is the only place that creates
 * a `queued` row — the worker handler transitions it through `running` →
 * `completed | failed`.
 */
import { desc, eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { crawlRun } from "@/lib/db/schema";
import { enqueueRunOnce } from "@/lib/queue/queues";
import type { CrawlRunRow } from "@/lib/providers/types";

export async function enqueueRun(crawlSourceId: string): Promise<CrawlRunRow> {
  const [row] = await db
    .insert(crawlRun)
    .values({
      crawlSourceId,
      status: "queued",
      pagesCount: 0,
    })
    .returning();

  if (!row) throw new Error("insert returned no row");
  await enqueueRunOnce(crawlSourceId, row.id);
  return row;
}

export async function listRunsForSource(crawlSourceId: string): Promise<CrawlRunRow[]> {
  return db
    .select()
    .from(crawlRun)
    .where(eq(crawlRun.crawlSourceId, crawlSourceId))
    .orderBy(desc(crawlRun.createdAt))
    .limit(100);
}

export async function loadRun(runId: string): Promise<CrawlRunRow | null> {
  const [row] = await db
    .select()
    .from(crawlRun)
    .where(eq(crawlRun.id, runId))
    .limit(1);
  return row ?? null;
}

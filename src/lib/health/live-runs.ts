/**
 * In-flight runs, queued or running, across the whole deployment. Fed by
 * polling from the operator UI; single grouped query.
 */
import { desc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { crawlRun, crawlSource } from "@/lib/db/schema";

export type LiveRunStatus = "queued" | "running";

export type LiveRunRow = {
  runId: string;
  crawlSourceId: string;
  sourceUrl: string;
  status: LiveRunStatus;
  startedAt: Date | null;
  createdAt: Date;
  elapsedMs: number | null;
};

export async function listLiveRuns(): Promise<LiveRunRow[]> {
  const rows = await db
    .select({
      runId: crawlRun.id,
      crawlSourceId: crawlRun.crawlSourceId,
      sourceUrl: crawlSource.url,
      status: crawlRun.status,
      startedAt: crawlRun.startedAt,
      createdAt: crawlRun.createdAt,
    })
    .from(crawlRun)
    .innerJoin(crawlSource, eq(crawlSource.id, crawlRun.crawlSourceId))
    .where(inArray(crawlRun.status, ["queued", "running"]))
    .orderBy(desc(crawlRun.createdAt))
    .limit(100);

  const now = Date.now();
  return rows.map((r) => ({
    runId: r.runId,
    crawlSourceId: r.crawlSourceId,
    sourceUrl: r.sourceUrl,
    status: r.status as LiveRunStatus,
    startedAt: r.startedAt,
    createdAt: r.createdAt,
    elapsedMs: r.startedAt ? now - r.startedAt.getTime() : null,
  }));
}

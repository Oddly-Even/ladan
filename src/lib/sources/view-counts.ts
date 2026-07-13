import { count, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { crawlSource, dataSource } from "@/lib/db/schema";

export type SourceViewCounts = {
  /** Every data_source row — exactly what the consolidated /sources list shows. */
  all: number;
  /**
   * crawl_source rows — target-page semantics: the badge sits next to a link to
   * /crawls, which lists crawl sources (including orphans and multi-linked ones),
   * so it can differ from /sources' web data_source row count.
   */
  web: number;
  push: number;
  /** Manual uploads have no spoke page — their view is /sources?kind=manual_upload. */
  upload: number;
  dataset: number;
  curated: number;
};

/** Per-view badge counts for the source view switcher, two aggregate queries. */
export async function loadSourceViewCounts(): Promise<SourceViewCounts> {
  const [byKind, [webRow]] = await Promise.all([
    db
      .select({ kind: dataSource.kind, count: sql<number>`count(*)::int` })
      .from(dataSource)
      .groupBy(dataSource.kind),
    db.select({ count: count() }).from(crawlSource),
  ]);
  const counts: SourceViewCounts = {
    all: 0,
    web: Number(webRow?.count ?? 0),
    push: 0,
    upload: 0,
    dataset: 0,
    curated: 0,
  };
  for (const row of byKind) {
    counts.all += row.count;
    if (row.kind === "manual_upload") counts.upload += row.count;
    else if (row.kind === "push" || row.kind === "dataset" || row.kind === "curated")
      counts[row.kind] += row.count;
  }
  return counts;
}

/**
 * Unified source catalog for a collection's "Källor + Filer" tab.
 *
 * Folds every source kind — web crawls, uploaded files, curated (OKF)
 * documents, open-data datasets, and push endpoints — into one normalized
 * `SourceEntry[]` the catalog panel renders directly, plus the per-kind chip
 * counts, the aggregate status strip, and the header totals. Display strings
 * (sizes, relative time, metric labels) are NOT baked in here: entries carry
 * structured data and the client row composes the localized text via
 * `useFormatter` / `useTranslations`. The same `SourceEntry` shape is produced
 * client-side for paginated files in the focused file view, so the mapping
 * stays in one place (`fileToEntry`).
 */
import { desc, inArray, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { crawlRun } from "@/lib/db/schema";
import {
  listCrawlSourcesForCollection,
  sourceIdsWithEmbeddings,
} from "@/lib/sources/crawl-sources";
import { computeSourceHealth } from "@/lib/health/source-health";
import {
  curatedTypeCountsBySource,
  listDataSourcesForCollection,
} from "@/lib/data-sources/data-sources";
import {
  countUploadedFilesForCollection,
  listUploadedFilesForCollection,
} from "@/lib/files/uploaded-files";
import {
  compareByAttention,
  fileStatus,
  fileToEntry,
  PREVIEW_CAP,
  SOURCE_KIND_ORDER,
  STATUS_ORDER,
  type SourceCatalog,
  type SourceEntry,
  type SourceKind,
  type SourceStatus,
} from "./source-catalog-types";

export type {
  SourceCatalog,
  SourceEntry,
  SourceKind,
  SourceStatus,
  SourceMetric,
  SourceDescriptor,
} from "./source-catalog-types";
export {
  fileToEntry,
  fileFormatLabel,
  compareByAttention,
  SOURCE_KIND_ORDER,
  PREVIEW_CAP,
} from "./source-catalog-types";

type TerminalRun = typeof crawlRun.$inferSelect;

/** Status for a web source from its health + most-recent run. */
export function webStatus(
  healthKind: ReturnType<typeof computeSourceHealth>["kind"],
  inflight: TerminalRun | null,
  lastRun: TerminalRun | null,
): SourceStatus {
  if (inflight) return inflight.status === "queued" ? "queued" : "running";
  if (healthKind === "overdue" || healthKind === "stuck") return "overdue";
  if (lastRun?.status === "failed") return "failed";
  if (healthKind === "never-run") return "queued";
  return "indexed";
}

/**
 * Assemble the full catalog for a collection. One call fans out the per-kind
 * queries; counts/strip always reflect the whole set, while the file group is
 * returned as an attention-first preview (the focused file view paginates the
 * rest server-side).
 */
export async function listSourceCatalog(
  collectionSlug: string,
  embeddingModelId: string,
): Promise<SourceCatalog> {
  const [webSources, dataSources, files, fileTotal] = await Promise.all([
    listCrawlSourcesForCollection(collectionSlug),
    listDataSourcesForCollection(collectionSlug),
    listUploadedFilesForCollection(collectionSlug, { limit: 500 }),
    countUploadedFilesForCollection(collectionSlug),
  ]);

  // --- web ------------------------------------------------------------------
  const webIds = webSources.map((s) => s.id);
  const [embedded, runs, pageCounts] = await Promise.all([
    sourceIdsWithEmbeddings(webIds, embeddingModelId),
    webIds.length
      ? db
          .select()
          .from(crawlRun)
          .where(inArray(crawlRun.crawlSourceId, webIds))
          .orderBy(crawlRun.crawlSourceId, desc(crawlRun.createdAt))
      : Promise.resolve([] as TerminalRun[]),
    webIds.length
      ? db.execute<{ source_id: string; pages: number; last_fetched: Date | null }>(sql`
          SELECT ds.crawl_source_id::text AS source_id,
                 COUNT(sd.id)::int AS pages,
                 MAX(sd.fetched_at) AS last_fetched
          FROM source_document sd
          JOIN data_source ds ON ds.id = sd.data_source_id
          WHERE ds.crawl_source_id IN (${sql.join(
            webIds.map((id) => sql`${id}::uuid`),
            sql`, `,
          )})
          GROUP BY ds.crawl_source_id
        `)
      : Promise.resolve([] as { source_id: string; pages: number; last_fetched: Date | null }[]),
  ]);

  const lastRunBySource = new Map<string, TerminalRun>();
  const inflightBySource = new Map<string, TerminalRun>();
  for (const run of runs) {
    if (run.status === "queued" || run.status === "running") {
      if (!inflightBySource.has(run.crawlSourceId)) inflightBySource.set(run.crawlSourceId, run);
    } else if (!lastRunBySource.has(run.crawlSourceId)) {
      lastRunBySource.set(run.crawlSourceId, run);
    }
  }
  const pageBySource = new Map(pageCounts.map((r) => [r.source_id, r]));

  const webEntries: SourceEntry[] = webSources.map((s) => {
    const lastRun = lastRunBySource.get(s.id) ?? null;
    const inflight = inflightBySource.get(s.id) ?? null;
    const health = computeSourceHealth({
      source: {
        refreshIntervalMinutes: s.refreshIntervalMinutes,
        nextRefreshAt: s.nextRefreshAt,
        autoRefresh: s.autoRefresh,
        paused: s.paused,
      },
      lastRun,
      runningRun: inflight,
      p95DurationMs: null,
    });
    const pages = pageBySource.get(s.id);
    return {
      id: s.id,
      kind: "web",
      title: hostOf(s.url),
      status: webStatus(health.kind, inflight, lastRun),
      updatedAt: pages?.last_fetched ? new Date(pages.last_fetched).toISOString() : null,
      detailHref: `/crawls/${s.id}?from=${encodeURIComponent(collectionSlug)}`,
      descriptor: {
        kind: "web",
        path: pathOf(s.url),
        pathPrefix: s.pathPrefix,
        crawlType: s.crawlType,
        refreshIntervalMinutes: s.refreshIntervalMinutes,
      },
      metric: pages ? { kind: "pages", value: pages.pages } : { kind: "pages", value: 0 },
      embeddingsOk: embedded.has(s.id),
    };
  });

  // --- files (attention-first preview) -------------------------------------
  const fileEntries = files.map(fileToEntry).sort(compareByAttention).slice(0, PREVIEW_CAP);

  // --- data sources: push / dataset / curated ------------------------------
  const pushSources = dataSources.filter((d) => d.kind === "push");
  const datasetSources = dataSources.filter((d) => d.kind === "dataset");
  const curatedSources = dataSources.filter((d) => d.kind === "curated");

  const [docCounts, datasetRows, curatedCounts] = await Promise.all([
    documentCountsBySource([...pushSources, ...curatedSources].map((d) => d.id)),
    datasetRowCounts(datasetSources.map((d) => d.id)),
    curatedTypeCountsBySource(curatedSources.map((d) => d.id)),
  ]);

  const curatedDocTotal = (id: string) =>
    (curatedCounts.get(id) ?? []).reduce((sum, t) => sum + t.count, 0);

  const curatedEntries: SourceEntry[] = curatedSources.map((d) => {
    const docs = curatedDocTotal(d.id);
    return {
      id: d.id,
      kind: "curated",
      title: d.name,
      status: docs > 0 ? "indexed" : "draft",
      updatedAt: d.createdAt?.toISOString() ?? null,
      detailHref: `/sources/curated/${d.id}`,
      descriptor: { kind: "curated", docCount: docs },
      metric: { kind: "documents", value: docs },
      embeddingsOk: null,
    };
  });

  const datasetEntries: SourceEntry[] = datasetSources.map((d) => {
    const rows = datasetRows.get(d.id) ?? 0;
    return {
      id: d.id,
      kind: "dataset",
      title: d.name,
      status: d.paused ? "draft" : rows > 0 ? "indexed" : "queued",
      updatedAt: d.createdAt?.toISOString() ?? null,
      detailHref: `/sources/dataset/${d.id}`,
      descriptor: {
        kind: "dataset",
        provider: providerOf(d.name),
        refreshIntervalMinutes: d.refreshIntervalMinutes,
      },
      metric: { kind: "rows", value: rows },
      embeddingsOk: null,
    };
  });

  const pushEntries: SourceEntry[] = pushSources.map((d) => {
    const docs = docCounts.get(d.id) ?? 0;
    return {
      id: d.id,
      kind: "push",
      title: d.name,
      status: docs > 0 ? "indexed" : "draft",
      updatedAt: d.createdAt?.toISOString() ?? null,
      detailHref: `/sources/push/${d.id}`,
      descriptor: { kind: "push", endpointPath: `/api/sources/${d.id}/documents` },
      metric: { kind: "documents", value: docs },
      embeddingsOk: null,
    };
  });

  const entries = [
    ...webEntries,
    ...fileEntries,
    ...curatedEntries,
    ...datasetEntries,
    ...pushEntries,
  ];

  const typeCounts: Record<SourceKind | "all", number> = {
    web: webSources.length,
    file: fileTotal,
    curated: curatedSources.length,
    dataset: datasetSources.length,
    push: pushSources.length,
    all:
      webSources.length +
      fileTotal +
      curatedSources.length +
      datasetSources.length +
      pushSources.length,
  };

  const groups = SOURCE_KIND_ORDER.map((kind) => ({ kind, count: typeCounts[kind] })).filter(
    (g) => g.count > 0,
  );

  // Status strip aggregates the WHOLE set. Files beyond the preview are counted
  // from the loaded rows (operator-sized, ≤500) so a queued/failed file off the
  // first preview page still shows in the strip.
  const allFileStatuses = files.map((f) => fileStatus(f.status));
  const statusCounts = new Map<SourceStatus, number>();
  for (const e of [...webEntries, ...curatedEntries, ...datasetEntries, ...pushEntries]) {
    statusCounts.set(e.status, (statusCounts.get(e.status) ?? 0) + 1);
  }
  for (const s of allFileStatuses) statusCounts.set(s, (statusCounts.get(s) ?? 0) + 1);
  const statusSummary = STATUS_ORDER.map((status) => ({
    status,
    count: statusCounts.get(status) ?? 0,
  })).filter((s) => s.count > 0);

  const documents =
    webEntries.reduce((sum, e) => sum + (e.metric?.kind === "pages" ? e.metric.value : 0), 0) +
    fileTotal +
    curatedEntries.reduce((sum, e) => sum + curatedDocTotal(e.id), 0) +
    datasetEntries.reduce((sum, e) => sum + (e.metric?.kind === "rows" ? e.metric.value : 0), 0) +
    pushEntries.reduce((sum, e) => sum + (docCounts.get(e.id) ?? 0), 0);

  return {
    entries,
    groups,
    typeCounts,
    statusSummary,
    totals: { sources: typeCounts.all, documents },
    fileTotal,
  };
}

/** COUNT(source_document) per data source (push + curated text documents). */
async function documentCountsBySource(ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await db.execute<{ data_source_id: string; n: number }>(sql`
    SELECT data_source_id::text AS data_source_id, COUNT(*)::int AS n
    FROM source_document
    WHERE data_source_id IN (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
    GROUP BY data_source_id
  `);
  return new Map(rows.map((r) => [r.data_source_id, r.n]));
}

/** Summed tabular row counts per dataset source (open-data datasets are row-oriented). */
async function datasetRowCounts(ids: string[]): Promise<Map<string, number>> {
  if (ids.length === 0) return new Map();
  const rows = await db.execute<{ data_source_id: string; rows: number }>(sql`
    SELECT data_source_id::text AS data_source_id,
           COALESCE(SUM((sheet ->> 'rowCount')::int), 0)::int AS rows
    FROM uploaded_file uf
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(uf.tabular_metadata -> 'sheets', '[]'::jsonb)) AS sheet
    WHERE uf.data_source_id IN (${sql.join(
      ids.map((id) => sql`${id}::uuid`),
      sql`, `,
    )})
    GROUP BY data_source_id
  `);
  return new Map(rows.map((r) => [r.data_source_id, r.rows]));
}

/** URL pathname for the web subtitle (`https://x.se/a/b?q` → `/a/b`). "/" → "". */
function pathOf(url: string): string {
  try {
    const p = new URL(url).pathname;
    return p === "/" ? "" : p.replace(/\/$/, "");
  } catch {
    return "";
  }
}

/** Bare host for a web source title (`https://boverket.se/x` → `boverket.se`). */
function hostOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "");
  } catch {
    return (
      url
        .replace(/^https?:\/\//, "")
        .replace(/^www\./, "")
        .split("/")[0] ?? url
    );
  }
}

/**
 * Dataset provider label, best-effort, from the source name. Dataset names are
 * `Provider – Title`; the provider is the dashed prefix. Null when absent.
 */
function providerOf(name: string): string | null {
  const m = name.split(/\s[–—-]\s/)[0];
  return m && m !== name ? m.trim() : null;
}

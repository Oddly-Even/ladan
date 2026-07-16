/**
 * Global source-health overview — the data behind Källhälsa (`/health`).
 *
 * Folds every source kind (web crawls, uploaded files, curated bundles,
 * open-data datasets, push endpoints) across ALL collections into one
 * `SourceHealthEntry[]`, plus the hero count tiles and the attention list.
 * This is the cross-cutting, un-scoped counterpart of the per-collection
 * `listSourceCatalog` — it reuses the same `computeSourceHealth` classifier and
 * `webStatus` mapping so a source reads identically on both surfaces, and adds
 * the two fields Källhälsa needs that the catalog doesn't compute: a per-source
 * `lastSuccessAt` and a `nextRun` descriptor.
 */
import { desc, inArray } from "drizzle-orm";
import { sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { crawlRun } from "@/lib/db/schema";
import { computeSourceHealth } from "@/lib/health/source-health";
import { fileStatus } from "@/lib/sources/source-catalog-types";
import { webStatus } from "@/lib/sources/source-catalog";
import {
  compareHealthEntries,
  countByHealth,
  isAttentionStatus,
  type NextRunInfo,
  type SourceHealthEntry,
  type SourceHealthOverview,
} from "./source-overview-types";

export type {
  NextRunInfo,
  SourceHealthCounts,
  SourceHealthEntry,
  SourceHealthOverview,
} from "./source-overview-types";

type TerminalRun = typeof crawlRun.$inferSelect;

const MIN_OVERDUE_GRACE_MS = 15 * 60_000;

/**
 * `db.execute` (raw SQL) returns timestamp columns as strings, not `Date` —
 * postgres.js' type parsers are bypassed on the raw path (the typed query
 * builder still returns `Date`). Normalize raw timestamp values at the boundary.
 */
function toDate(v: string | Date | null | undefined): Date | null {
  if (v == null) return null;
  return v instanceof Date ? v : new Date(v);
}

export async function loadSourceHealthOverview(): Promise<SourceHealthOverview> {
  const now = Date.now();
  const [web, dataSources, files] = await Promise.all([
    loadWebEntries(now),
    loadDataSourceEntries(now),
    loadFileEntries(),
  ]);

  const all = [...web, ...dataSources, ...files].sort(compareHealthEntries);
  const counts = countByHealth(all);
  const attention = all.filter((e) => e.attention);
  return { counts, attention, all };
}

let attentionCache: { at: number; count: number } | null = null;
const ATTENTION_COUNT_TTL_MS = 30_000;

/**
 * Count of sources needing operator attention — the sidebar dot on /sources.
 * Runs the same classifier as Källhälsa (a bespoke count-only SQL would drift
 * from `computeSourceHealth`), behind a short process-local TTL so the app
 * shell doesn't recompute the full overview on every navigation.
 */
export async function countSourcesNeedingAttention(): Promise<number> {
  const now = Date.now();
  if (attentionCache && now - attentionCache.at < ATTENTION_COUNT_TTL_MS) {
    return attentionCache.count;
  }
  const overview = await loadSourceHealthOverview();
  attentionCache = { at: now, count: overview.attention.length };
  return attentionCache.count;
}

// --- web ---------------------------------------------------------------------

type WebRow = {
  data_source_id: string;
  crawl_source_id: string;
  url: string;
  refresh_interval_minutes: number;
  next_refresh_at: string; // crawl_source.next_refresh_at is NOT NULL
  auto_refresh: boolean;
  paused: boolean;
  collection_name: string;
  collection_slug: string;
};

async function loadWebEntries(now: number): Promise<SourceHealthEntry[]> {
  const rows = await db.execute<WebRow>(sql`
    SELECT ds.id::text AS data_source_id, cs.id::text AS crawl_source_id, cs.url,
           cs.refresh_interval_minutes, cs.next_refresh_at, cs.auto_refresh, cs.paused,
           c.name AS collection_name, c.slug AS collection_slug
    FROM data_source ds
    JOIN crawl_source cs ON cs.id = ds.crawl_source_id
    JOIN collection c ON c.id = ds.collection_id
    WHERE ds.kind = 'web'
  `);
  if (rows.length === 0) return [];

  const ids = rows.map((r) => r.crawl_source_id);
  const runs = await db
    .select()
    .from(crawlRun)
    .where(inArray(crawlRun.crawlSourceId, ids))
    .orderBy(crawlRun.crawlSourceId, desc(crawlRun.createdAt));

  const lastTerminal = new Map<string, TerminalRun>();
  const inflight = new Map<string, TerminalRun>();
  const lastSuccess = new Map<string, Date>();
  for (const run of runs) {
    if (run.status === "queued" || run.status === "running") {
      if (!inflight.has(run.crawlSourceId)) inflight.set(run.crawlSourceId, run);
    } else if (!lastTerminal.has(run.crawlSourceId)) {
      lastTerminal.set(run.crawlSourceId, run);
    }
    if (run.status === "completed" && run.finishedAt && !lastSuccess.has(run.crawlSourceId)) {
      lastSuccess.set(run.crawlSourceId, run.finishedAt);
    }
  }

  return rows.map((r) => {
    const lastRun = lastTerminal.get(r.crawl_source_id) ?? null;
    const running = inflight.get(r.crawl_source_id) ?? null;
    const nextRefreshAt = new Date(r.next_refresh_at);
    const health = computeSourceHealth({
      source: {
        refreshIntervalMinutes: r.refresh_interval_minutes,
        nextRefreshAt,
        autoRefresh: r.auto_refresh,
        paused: r.paused,
      },
      lastRun,
      runningRun: running,
      p95DurationMs: null,
      now,
    });
    const status = webStatus(health.kind, running, lastRun);
    const success = lastSuccess.get(r.crawl_source_id) ?? null;

    let nextRun: NextRunInfo;
    if (running) nextRun = { kind: "running" };
    else if (r.paused) nextRun = { kind: "paused" };
    else if (r.auto_refresh) nextRun = { kind: "scheduled", at: nextRefreshAt.toISOString() };
    else nextRun = { kind: "manual" };

    return {
      // Per data_source link (a crawl source shared across collections appears
      // once per collection) so entry ids stay unique; href targets the crawl.
      id: r.data_source_id,
      kind: "web",
      title: hostOf(r.url) + pathOf(r.url),
      href: `/crawls/${r.crawl_source_id}`,
      collectionName: r.collection_name,
      collectionSlug: r.collection_slug,
      status,
      attention: isAttentionStatus(status),
      reason: health.reason,
      lastSuccessAt: success?.toISOString() ?? null,
      nextRun,
    } satisfies SourceHealthEntry;
  });
}

// --- push / dataset / curated ------------------------------------------------

type DocRow = {
  id: string;
  kind: "push" | "curated";
  name: string;
  paused: boolean;
  docs: number;
  last_indexed: string | null;
  collection_name: string;
  collection_slug: string;
};

type DatasetRow = {
  id: string;
  name: string;
  paused: boolean;
  next_refresh_at: string | null;
  config: Record<string, unknown>;
  files: number;
  last_processed: string | null;
  collection_name: string;
  collection_slug: string;
};

async function loadDataSourceEntries(now: number): Promise<SourceHealthEntry[]> {
  const [docRows, datasetRows] = await Promise.all([
    db.execute<DocRow>(sql`
      SELECT ds.id::text AS id, ds.kind, ds.name, ds.paused,
             count(sd.id)::int AS docs, max(sd.indexed_at) AS last_indexed,
             c.name AS collection_name, c.slug AS collection_slug
      FROM data_source ds
      JOIN collection c ON c.id = ds.collection_id
      LEFT JOIN source_document sd ON sd.data_source_id = ds.id
      WHERE ds.kind IN ('push', 'curated')
      GROUP BY ds.id, c.name, c.slug
    `),
    db.execute<DatasetRow>(sql`
      SELECT ds.id::text AS id, ds.name, ds.paused, ds.next_refresh_at, ds.config,
             count(uf.id)::int AS files, max(uf.processed_at) AS last_processed,
             c.name AS collection_name, c.slug AS collection_slug
      FROM data_source ds
      JOIN collection c ON c.id = ds.collection_id
      LEFT JOIN uploaded_file uf ON uf.data_source_id = ds.id
      WHERE ds.kind = 'dataset'
      GROUP BY ds.id, c.name, c.slug
    `),
  ]);

  const docEntries = docRows.map((r) => {
    const status = r.docs > 0 ? "indexed" : "draft";
    const nextRun: NextRunInfo =
      r.kind === "push"
        ? r.paused
          ? { kind: "paused" }
          : { kind: "continuous" }
        : { kind: "manual" };
    return {
      id: r.id,
      kind: r.kind,
      title: r.name,
      href: r.kind === "push" ? `/sources/push/${r.id}` : `/sources/curated/${r.id}`,
      collectionName: r.collection_name,
      collectionSlug: r.collection_slug,
      status,
      attention: false,
      reason: r.docs > 0 ? `${r.docs} documents indexed` : "No documents yet",
      lastSuccessAt: toDate(r.last_indexed)?.toISOString() ?? null,
      nextRun,
    } satisfies SourceHealthEntry;
  });

  const datasetEntries = datasetRows.map((r) => {
    const intervalMin =
      typeof r.config.refreshIntervalMinutes === "number" ? r.config.refreshIntervalMinutes : 1440;
    const graceMs = Math.max(MIN_OVERDUE_GRACE_MS, Math.floor(intervalMin * 60_000 * 0.5));
    const nextRefreshAt = toDate(r.next_refresh_at);
    const overdue = !r.paused && nextRefreshAt != null && nextRefreshAt.getTime() + graceMs < now;

    let status: SourceHealthEntry["status"];
    let reason: string;
    if (r.paused) {
      status = "draft";
      reason = "Paused by operator";
    } else if (overdue) {
      status = "overdue";
      reason = "Scheduled pull is overdue";
    } else if (r.files > 0) {
      status = "indexed";
      reason = `${r.files} files pulled`;
    } else {
      status = "queued";
      reason = "First pull pending";
    }

    const nextRun: NextRunInfo = r.paused
      ? { kind: "paused" }
      : nextRefreshAt
        ? { kind: "scheduled", at: nextRefreshAt.toISOString() }
        : { kind: "manual" };

    return {
      id: r.id,
      kind: "dataset",
      title: r.name,
      href: "/open-data",
      collectionName: r.collection_name,
      collectionSlug: r.collection_slug,
      status,
      attention: isAttentionStatus(status),
      reason,
      lastSuccessAt: toDate(r.last_processed)?.toISOString() ?? null,
      nextRun,
    } satisfies SourceHealthEntry;
  });

  return [...docEntries, ...datasetEntries];
}

// --- files -------------------------------------------------------------------

type FileRow = {
  id: string;
  name: string;
  status: "queued" | "processing" | "ready" | "failed";
  error: string | null;
  processed_at: string | null;
  collection_name: string;
  collection_slug: string;
};

async function loadFileEntries(): Promise<SourceHealthEntry[]> {
  // Operator manual uploads only: collection-owned, no data-source wrapper
  // (dataset/push files belong to their dataset/push source) and not MCP-owned.
  const rows = await db.execute<FileRow>(sql`
    SELECT uf.id::text AS id, uf.name, uf.status, uf.error, uf.processed_at,
           c.name AS collection_name, c.slug AS collection_slug
    FROM uploaded_file uf
    JOIN collection c ON c.id = uf.collection_id
    WHERE uf.collection_id IS NOT NULL
      AND uf.data_source_id IS NULL
      AND uf.mcp_server_id IS NULL
  `);

  return rows.map((r) => {
    const status = fileStatus(r.status);
    let reason: string;
    if (r.status === "failed") reason = r.error ?? "Processing failed";
    else if (r.status === "ready") reason = "Processed";
    else if (r.status === "processing") reason = "Processing";
    else reason = "Queued for processing";

    return {
      id: r.id,
      kind: "file",
      title: r.name,
      href: `/collections/${r.collection_slug}`,
      collectionName: r.collection_name,
      collectionSlug: r.collection_slug,
      status,
      attention: isAttentionStatus(status),
      reason,
      lastSuccessAt: r.status === "ready" ? (toDate(r.processed_at)?.toISOString() ?? null) : null,
      nextRun: { kind: "manual" },
    } satisfies SourceHealthEntry;
  });
}

// --- url helpers (mirrors source-catalog's private formatters) ---------------

/** URL pathname for the web subtitle (`https://x.se/a/b?q` → `/a/b`). "/" → "". */
function pathOf(url: string): string {
  try {
    const p = new URL(url).pathname;
    return p === "/" ? "" : p.replace(/\/$/, "");
  } catch {
    return "";
  }
}

/** Bare host (`https://www.boverket.se/x` → `boverket.se`). */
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

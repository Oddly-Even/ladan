/**
 * Client-safe types + pure helpers for the global source-health overview that
 * backs the Källhälsa page. Kept apart from `source-overview.ts` (which imports
 * the DB client) so the client table/list components can import the shapes
 * without pulling server-only code into the bundle.
 *
 * Reuses the cross-kind `SourceStatus` / `SourceKind` vocabulary from the
 * collection-scoped source catalog so a source reads the same on its Källor tab
 * and on Källhälsa.
 */
import type { SourceKind, SourceStatus } from "@/lib/sources/source-catalog-types";

export type { SourceKind, SourceStatus } from "@/lib/sources/source-catalog-types";

/**
 * What the source's next refresh looks like — drives the "Nästa körning" cell.
 *  - `running`: a run is in flight now.
 *  - `scheduled`: the sweep will pick it up at `at` (web/dataset on a cadence).
 *  - `paused`: the operator paused it.
 *  - `manual`: only ever runs on demand (curated, uploaded files).
 *  - `continuous`: always-on ingest with no schedule (push endpoints).
 */
export type NextRunInfo =
  | { kind: "running" }
  | { kind: "scheduled"; at: string }
  | { kind: "paused" }
  | { kind: "manual" }
  | { kind: "continuous" };

export type SourceHealthEntry = {
  /** `data_source` id for web/push/dataset/curated, `uploaded_file` id for files. */
  id: string;
  kind: SourceKind;
  /** Host+path for web, file/dataset/source name otherwise. */
  title: string;
  /** Where the source's detail / settings live; null when it has no own page. */
  href: string | null;
  collectionName: string;
  collectionSlug: string;
  status: SourceStatus;
  /** Failed or overdue — the rows the "Behöver åtgärd" list surfaces. */
  attention: boolean;
  /** Short English fragment explaining the status. */
  reason: string;
  /** ISO string of the last successful index/pull, or null if never. */
  lastSuccessAt: string | null;
  nextRun: NextRunInfo;
};

export type SourceHealthCounts = {
  all: number;
  /** `indexed` — fresh and healthy. */
  fresh: number;
  /** `overdue` — a scheduled refresh slipped. */
  overdue: number;
  /** `failed` — the last run failed. */
  failed: number;
  /** `running` + `queued` — currently working. */
  running: number;
};

export type SourceHealthOverview = {
  counts: SourceHealthCounts;
  /** Attention-first, ready to render under "Behöver åtgärd". */
  attention: SourceHealthEntry[];
  /** Every source, attention-first then most-recently-succeeded. */
  all: SourceHealthEntry[];
};

/** Statuses an operator must act on. Mirrors `isAttentionKind` for web. */
export function isAttentionStatus(status: SourceStatus): boolean {
  return status === "failed" || status === "overdue";
}

const ATTENTION_RANK: Record<SourceStatus, number> = {
  failed: 0,
  overdue: 1,
  queued: 2,
  running: 3,
  draft: 4,
  indexed: 5,
};

/** Attention-first, then most-recently-succeeded. */
export function compareHealthEntries(a: SourceHealthEntry, b: SourceHealthEntry): number {
  const r = ATTENTION_RANK[a.status] - ATTENTION_RANK[b.status];
  if (r !== 0) return r;
  const at = a.lastSuccessAt ? Date.parse(a.lastSuccessAt) : 0;
  const bt = b.lastSuccessAt ? Date.parse(b.lastSuccessAt) : 0;
  return bt - at;
}

/**
 * Roll the per-source statuses into the hero count tiles. Pure so it can be
 * unit-tested and reused by callers that already hold the entry list.
 */
export function countByHealth(entries: SourceHealthEntry[]): SourceHealthCounts {
  const counts: SourceHealthCounts = {
    all: entries.length,
    fresh: 0,
    overdue: 0,
    failed: 0,
    running: 0,
  };
  for (const e of entries) {
    if (e.status === "indexed") counts.fresh += 1;
    else if (e.status === "overdue") counts.overdue += 1;
    else if (e.status === "failed") counts.failed += 1;
    else if (e.status === "running" || e.status === "queued") counts.running += 1;
  }
  return counts;
}

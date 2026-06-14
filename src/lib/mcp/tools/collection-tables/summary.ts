/**
 * Per-collection dataset summaries — the "what tables can I query here?" digest
 * shared by `describe_scope` (the front-of-house answer) and the audience-draft
 * helper. Both surfaces are otherwise blind to tabular content: datasets land
 * as `uploaded_file` rows with `tabular_metadata`, never as `source_document`
 * rows, so a dataset-only collection would look empty and the assistant would
 * fall back to overclaiming "all of <source>". This reduces each ready tabular
 * file to its name + columns so those surfaces can name what actually exists.
 *
 * It also projects each dataset's key columns into the VALUES they cover —
 * distinct value lists (which municipalities, which KPIs) and numeric/temporal
 * ranges (which years) — so the scope answer can state a dataset's real extent
 * up front instead of inviting a question the data can't resolve. These come
 * straight from the per-column `profile` computed once at ingest (see
 * `src/lib/files/tabular/duckdb.ts`); reading them here is a pure metadata read,
 * no DuckDB roundtrip — which is why the provisioning fingerprint can call this
 * freely.
 *
 * Built on `listCollectionTables`, so it inherits the same collection-scope /
 * ready / tabular-only guarantees.
 */
import type { TabularColumn } from "@/lib/files/tabular/types";
import { listCollectionTables, type CollectionTableListing } from "./authorize";

/** Per-dataset cap so a wide table can't blow up the scope payload. */
const MAX_COLUMNS_PER_DATASET = 24;

/**
 * One profiled column. A column whose ingest profile enumerated its distinct
 * values carries `values`; a wide numeric/temporal column carries its `range`.
 * High-cardinality free text has neither and is omitted (not a useful dimension).
 */
export type DatasetDimension =
  | { column: string; distinct_count: number; values: string[] }
  | { column: string; distinct_count: number; range: { min: string; max: string } };

/** One tabular dataset, reduced to the signal a scope answer needs. */
export type DatasetSummary = {
  /** `uploaded_file.name` — the KPI / table title. */
  name: string;
  /** Total rows across all sheets. */
  rows: number;
  /** Distinct column names across all sheets, capped. */
  columns: string[];
  /** Per-column value coverage, from the ingest-time profile. Omitted when none profiled. */
  dimensions?: DatasetDimension[];
};

/**
 * Map each collection in `collectionIds` to its ready tabular datasets. Single
 * sheet collapses to one entry; a multi-sheet xlsx unions its sheet columns.
 * Collections with no datasets are simply absent from the map.
 */
export async function summarizeCollectionDatasets(
  collectionIds: string[],
): Promise<Map<string, DatasetSummary[]>> {
  if (collectionIds.length === 0) return new Map();
  const tables = await listCollectionTables(collectionIds);
  const byCollection = new Map<string, DatasetSummary[]>();
  for (const table of tables) {
    let rows = 0;
    const columns: string[] = [];
    const seen = new Set<string>();
    for (const sheet of table.tabularMetadata.sheets) {
      rows += sheet.rowCount;
      for (const col of sheet.columns) {
        if (seen.has(col.name)) continue;
        seen.add(col.name);
        if (columns.length < MAX_COLUMNS_PER_DATASET) columns.push(col.name);
      }
    }
    const dimensions = readDimensions(table);
    const summary: DatasetSummary = {
      name: table.name,
      rows,
      columns,
      ...(dimensions.length > 0 ? { dimensions } : {}),
    };
    const existing = byCollection.get(table.collectionId);
    if (existing) existing.push(summary);
    else byCollection.set(table.collectionId, [summary]);
  }
  return byCollection;
}

/**
 * Project the cached per-column profiles into the scope-answer dimension shape.
 * Single-sheet only — a multi-sheet xlsx has per-sheet columns that don't union
 * into one value list. Columns ingested before profiling existed (no `profile`)
 * are simply skipped.
 */
function readDimensions(table: CollectionTableListing): DatasetDimension[] {
  const sheets = table.tabularMetadata.sheets;
  if (sheets.length !== 1) return [];
  const dimensions: DatasetDimension[] = [];
  for (const col of sheets[0]!.columns) {
    const dim = dimensionFromColumn(col);
    if (dim) dimensions.push(dim);
  }
  return dimensions;
}

function dimensionFromColumn(col: TabularColumn): DatasetDimension | null {
  const profile = col.profile;
  if (!profile) return null;
  if (profile.values && profile.values.length > 0) {
    return { column: col.name, distinct_count: profile.distinctCount, values: profile.values };
  }
  if (profile.min !== undefined && profile.max !== undefined) {
    return {
      column: col.name,
      distinct_count: profile.distinctCount,
      range: { min: profile.min, max: profile.max },
    };
  }
  return null;
}

/**
 * Per-collection dataset summaries — the "what tables can I query here?" digest
 * shared by `describe_scope` (the front-of-house answer) and the audience-draft
 * helper. Both surfaces are otherwise blind to tabular content: datasets land
 * as `uploaded_file` rows with `tabular_metadata`, never as `source_document`
 * rows, so a dataset-only collection would look empty and the assistant would
 * fall back to overclaiming "all of <source>". This reduces each ready tabular
 * file to its name + columns so those surfaces can name what actually exists.
 *
 * Built on `listCollectionTables`, so it inherits the same collection-scope /
 * ready / tabular-only guarantees.
 */
import { listCollectionTables } from "./authorize";

/** Per-dataset cap so a wide table can't blow up the scope payload. */
const MAX_COLUMNS_PER_DATASET = 24;

/** One tabular dataset, reduced to the signal a scope answer needs. */
export type DatasetSummary = {
  /** `uploaded_file.name` — the KPI / table title. */
  name: string;
  /** Total rows across all sheets. */
  rows: number;
  /** Distinct column names across all sheets, capped. */
  columns: string[];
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
    const summary: DatasetSummary = { name: table.name, rows, columns };
    const existing = byCollection.get(table.collectionId);
    if (existing) existing.push(summary);
    else byCollection.set(table.collectionId, [summary]);
  }
  return byCollection;
}

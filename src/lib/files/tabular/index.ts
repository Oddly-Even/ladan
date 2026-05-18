/**
 * Tabular-file registry. Sibling of `extractors/` — when a MIME type lives
 * here, the file SKIPS the chunk/embed pipeline and is instead served by the
 * SQL-backed `inspect_table` / `query_table` tools.
 *
 * Why a separate registry: the extractor contract returns text segments that
 * the chunker + embedder consume. Rows of a CSV are near-duplicates in
 * embedding space and aggregations need the whole table, not a top-k. Trying
 * to express tabular ingest as "an extractor that returns no segments" would
 * lie about what the file is — better to gate the ingest worker on
 * `getTabularKind(mime)` and dispatch to a parallel path.
 *
 * Phase 1: CSV only. Phase 2 adds XLSX via SheetJS conversion at ingest.
 */

export type TabularKind = "csv" | "xlsx";

const TABULAR_MIME_TO_KIND: Record<string, TabularKind> = {
  "text/csv": "csv",
  // Modern Excel (.xlsx). Legacy .xls is intentionally not in Phase 1/2;
  // ExcelJS supports reading it but the format is rare enough that we
  // wait for a real ask before widening.
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
};

export function getTabularKind(mimeType: string): TabularKind | null {
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return TABULAR_MIME_TO_KIND[base] ?? null;
}

/** Operator-facing list — used by upload endpoints in MIME validation messages. */
export const TABULAR_MIME_TYPES = Object.keys(TABULAR_MIME_TO_KIND);

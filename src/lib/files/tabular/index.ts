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
 * CSV and XLSX (converted to CSV at ingest) plus Parquet, queried directly via
 * DuckDB's `read_parquet`.
 */

export type TabularKind = "csv" | "xlsx" | "parquet";

const TABULAR_MIME_TO_KIND: Record<string, TabularKind> = {
  "text/csv": "csv",
  // Modern Excel (.xlsx). Legacy .xls is intentionally not in Phase 1/2;
  // ExcelJS supports reading it but the format is rare enough that we
  // wait for a real ask before widening.
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  // Apache Parquet — columnar and self-describing (schema + types in the
  // footer), so ingest reads it natively with no CSV parse or reject handling.
  // `application/octet-stream` is intentionally NOT mapped: it is the catch-all
  // MIME for any binary, so a producer must send a real Parquet content type.
  "application/vnd.apache.parquet": "parquet",
  "application/x-parquet": "parquet",
  "application/parquet": "parquet",
};

export function getTabularKind(mimeType: string): TabularKind | null {
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return TABULAR_MIME_TO_KIND[base] ?? null;
}

/** Operator-facing list — used by upload endpoints in MIME validation messages. */
export const TABULAR_MIME_TYPES = Object.keys(TABULAR_MIME_TO_KIND);

/** Canonical Parquet content type, used when writing Parquet datasets. */
export const PARQUET_MIME_TYPE = "application/vnd.apache.parquet";

/**
 * DuckDB wrapper used by the tabular ingest + query paths. One in-memory
 * DuckDBInstance per process (lazy), a fresh connection per call (cheap —
 * sub-millisecond). Each connection registers a temporary view `t` over a
 * CSV path so the host LLM writes `SELECT … FROM t` without needing to know
 * the generated identifier or the underlying file path.
 *
 * Safety:
 *   - CSV paths are minted internally (`tempCsvPath(contentHash)`) under
 *     `os.tmpdir()`, so they aren't user-controlled. We still single-quote
 *     them defensively inside DuckDB SQL.
 *   - User SQL (from the host LLM) is wrapped as `SELECT * FROM (<sql>)
 *     LIMIT (rowLimit + 1)` so a runaway-row query is bounded; the (rowLimit
 *     + 1)th row signals `truncated: true`.
 *   - Statement timeout is intentionally NOT enforced in Phase 1. DuckDB
 *     doesn't expose a `statement_timeout` setting — cancellation goes
 *     through `connection.interrupt()` from another task. Phase 3 (limits
 *     hardening) wires a race between the query and a `setTimeout` that
 *     calls `interrupt()`. Until then, the rowLimit wrapper is the only
 *     bound, which is acceptable for the operator-trusted host LLM.
 *
 * Phase 3 will also add an LRU temp-file cache keyed on `content_hash` so
 * repeat queries skip the S3 fetch.
 */
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DuckDBInstance, type DuckDBConnection } from "@duckdb/node-api";
import { s3GetBuffer } from "@/lib/files/storage";

const TMP_DIR = join(tmpdir(), "eneo-knowledge-duckdb");

let _instance: Promise<DuckDBInstance> | null = null;
function getInstance(): Promise<DuckDBInstance> {
  if (!_instance) _instance = DuckDBInstance.create(":memory:");
  return _instance;
}

async function openConnection(): Promise<DuckDBConnection> {
  const instance = await getInstance();
  return instance.connect();
}

/**
 * Render a temp-file path for a given content hash. The hash makes the path
 * stable across repeat queries of the same file (so the LRU cache in Phase 3
 * can dedup) and collision-free across different files.
 */
export function tempCsvPath(contentHashHex: string): string {
  return join(TMP_DIR, `${contentHashHex}.csv`);
}

/**
 * Pull bytes from S3 and write them to the deterministic temp path. Used by
 * both the ingest path (one-shot describe) and the query path (every
 * invocation). Idempotent — overwrites any existing file with the same hash.
 */
export async function materializeCsvFromS3(
  storageKey: string,
  contentHashHex: string,
): Promise<string> {
  await mkdir(TMP_DIR, { recursive: true });
  const bytes = await s3GetBuffer(storageKey);
  const path = tempCsvPath(contentHashHex);
  await writeFile(path, bytes);
  return path;
}

/** Escape a path for safe inclusion in a DuckDB single-quoted string literal. */
function quoteSqlString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`;
}

export type DescribeCsvResult = {
  columns: Array<{ name: string; type: string }>;
  rowCount: number;
  sampleRows: Array<Record<string, unknown>>;
};

/**
 * Run `DESCRIBE` + `COUNT(*)` + a 5-row sample query against a local CSV path
 * via DuckDB's native `read_csv_auto`. Used by the ingest path to cache
 * schema/sample into `uploaded_file.tabular_metadata` so `inspect_table`
 * never has to re-parse the file.
 */
export async function describeCsv(csvPath: string): Promise<DescribeCsvResult> {
  const conn = await openConnection();
  try {
    const csvLit = quoteSqlString(csvPath);

    const descReader = await conn.runAndReadAll(`DESCRIBE SELECT * FROM read_csv_auto(${csvLit})`);
    const descRows = descReader.getRowObjectsJS();
    const columns = descRows.map((r) => ({
      name: String(r.column_name),
      type: String(r.column_type),
    }));

    const countReader = await conn.runAndReadAll(
      `SELECT COUNT(*) AS n FROM read_csv_auto(${csvLit})`,
    );
    const countCell = countReader.getRowsJS()[0]?.[0];
    const rowCount = toFiniteNumber(countCell);

    const sampleReader = await conn.runAndReadAll(`SELECT * FROM read_csv_auto(${csvLit}) LIMIT 5`);
    const sampleRows = sampleReader.getRowObjectsJson() as Array<Record<string, unknown>>;

    return { columns, rowCount, sampleRows };
  } finally {
    conn.closeSync();
  }
}

export type RunQueryInput = {
  csvPath: string;
  sql: string;
  /** Maximum rows returned to the caller (default 500). The wrapper requests
   *  `rowLimit + 1` so we can detect truncation. */
  rowLimit?: number;
};

export type RunQueryResult = {
  columns: string[];
  rows: unknown[][];
  /** Rows actually included in `rows`. Capped at `rowLimit`. */
  returnedRows: number;
  /** True when the query produced more than `rowLimit` rows. */
  truncated: boolean;
};

/**
 * Execute a SQL string against the CSV at `csvPath`. The user SQL is wrapped
 * in `SELECT * FROM (…) AS _user_q LIMIT (rowLimit + 1)` so a runaway SELECT
 * never streams unbounded rows to the caller; the (rowLimit+1)th row sets
 * `truncated: true`. The CSV is exposed inside the connection as a temporary
 * view named `t` so the LLM writes `SELECT … FROM t WHERE …` without seeing
 * the path.
 */
export async function runQuery(input: RunQueryInput): Promise<RunQueryResult> {
  const rowLimit = input.rowLimit ?? 500;
  const conn = await openConnection();
  try {
    await conn.run(
      `CREATE OR REPLACE TEMPORARY VIEW t AS SELECT * FROM read_csv_auto(${quoteSqlString(input.csvPath)})`,
    );
    const wrapped = `SELECT * FROM (${input.sql}) AS _user_q LIMIT ${rowLimit + 1}`;
    const reader = await conn.runAndReadAll(wrapped);
    const columns = reader.columnNames();
    const allRows = reader.getRowsJson() as unknown[][];
    const truncated = allRows.length > rowLimit;
    const rows = truncated ? allRows.slice(0, rowLimit) : allRows;
    return { columns, rows, returnedRows: rows.length, truncated };
  } finally {
    conn.closeSync();
  }
}

/**
 * Coerce DuckDB's `getRowsJS()` cell value into a finite JS number. BIGINT
 * comes back as a JS bigint; we narrow to number for row counts (always well
 * below 2^53 — a CSV with that many rows wouldn't make it through ingest).
 */
function toFiniteNumber(value: unknown): number {
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "number" && Number.isFinite(value)) return value;
  return 0;
}

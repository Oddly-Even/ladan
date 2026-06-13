/**
 * Shared wire-shaping for the tabular tool pairs — the workbench trio
 * (`inspect_table` / `query_table` / `assert_table`) and the collection trio
 * (`inspect_dataset` / `query_dataset` / `assert_dataset`). The two surfaces
 * differ ONLY in authorization (session visibility vs collection scope); the
 * sheet resolution, DuckDB execution, and JSON response shapes are identical
 * and live here so they can't drift.
 */
import { z } from "zod";
import { executeTabularQuery } from "@/lib/files/tabular/execute-query";
import { runTabularChecks, type TabularCheck } from "@/lib/files/tabular/run-checks";
import { tabularQueryLimits } from "@/lib/sandbox/limits";
import type { TabularMetadata } from "@/lib/files/tabular/types";

type Sheet = TabularMetadata["sheets"][number];

/** One MCP text block — success or `isError` per the flag. */
export type TabularToolResult = {
  content: [{ type: "text"; text: string }];
  isError?: boolean;
};

export function tabularTextResult(text: string, isError = false): TabularToolResult {
  return isError
    ? { content: [{ type: "text", text }], isError: true }
    : { content: [{ type: "text", text }] };
}

/**
 * Optional sheet-name input, shared by all six tools. `z.preprocess` so the
 * operator playground (which always submits a string) can leave the field
 * blank and have it round-trip as `undefined`; LLM callers either omit the
 * key entirely or send a real name.
 */
export const SheetInputSchema = z
  .preprocess(
    (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
    z.string().min(1).max(200).optional(),
  )
  .describe(
    "Optional sheet name (xlsx only — csv files have a single sheet named 'Sheet1'). When omitted, the first sheet is used.",
  );

/**
 * Resolve the requested sheet (or the first one) from a file's cached
 * tabular metadata. Returns the not-found message as a string so each tool
 * can wrap it in its own error envelope.
 */
export function resolveSheet(
  meta: TabularMetadata,
  fileName: string,
  requested: string | undefined,
): { sheet: Sheet } | { error: string } {
  const sheet =
    requested === undefined ? meta.sheets[0] : meta.sheets.find((s) => s.name === requested);
  if (!sheet) {
    const available = meta.sheets.map((s) => s.name).join(", ");
    return { error: `sheet '${requested}' not found in ${fileName}; available: ${available}` };
  }
  return { sheet };
}

/**
 * The DuckDB source format for a file's sheets, derived from its kind. CSV and
 * XLSX both store CSV blobs (XLSX is converted at ingest); Parquet stores the
 * Parquet blob, read via `read_parquet`.
 */
export function sheetFormat(meta: TabularMetadata): "csv" | "parquet" {
  return meta.kind === "parquet" ? "parquet" : "csv";
}

/** The inspect tools' response: cached schema + samples, no DuckDB roundtrip. */
export function inspectSheetResult(
  fileName: string,
  meta: TabularMetadata,
  sheet: Sheet,
): TabularToolResult {
  return tabularTextResult(
    JSON.stringify({
      name: fileName,
      kind: meta.kind,
      sheet: {
        name: sheet.name,
        columns: sheet.columns,
        row_count: sheet.rowCount,
        // Lines skipped at ingest as unparseable. Absent on rows ingested
        // before the coverage envelope existed.
        ...(sheet.rejectedRows !== undefined ? { rejected_rows: sheet.rejectedRows } : {}),
        sample_rows: sheet.sampleRows,
      },
      available_sheets: meta.sheets.map((s) => s.name),
      query_alias: "t",
    }),
  );
}

/**
 * The query tools' execute + response shaping. Runs inline or on the exec
 * worker per `EXEC_INLINE` (authorization already happened at the call site).
 * Bad SQL / timeout / OOM surfaces to the LLM verbatim (as `isError`) so it
 * can fix and retry; `explain` returns DuckDB's plan instead of executing.
 */
export async function executeQueryResult(args: {
  storageKey: string;
  format?: "csv" | "parquet";
  sql: string;
  explain?: boolean;
}): Promise<TabularToolResult> {
  let result;
  try {
    result = await executeTabularQuery({
      storageKey: args.storageKey,
      format: args.format,
      sql: args.sql,
      explain: args.explain,
    });
  } catch (err) {
    // Across the worker boundary the concrete error class is lost, but the
    // message is preserved.
    const message = err instanceof Error ? err.message : String(err);
    return tabularTextResult(JSON.stringify({ error: message, sql: args.sql }), true);
  }

  if (args.explain) {
    // EXPLAIN rows are (key, plan-text) pairs; join into one plan string.
    const plan = result.rows.map((r) => r.map((c) => String(c)).join("\n")).join("\n");
    return tabularTextResult(
      JSON.stringify({
        explain: plan,
        parsed_rows: result.parsedRows,
        rejected_rows: result.rejectedRows,
      }),
    );
  }
  return tabularTextResult(
    JSON.stringify({
      columns: result.columns,
      rows: result.rows,
      returned_rows: result.returnedRows,
      truncated: result.truncated,
      row_limit: tabularQueryLimits().rowLimit,
      // Coverage: how much of the file the query actually saw.
      // rejected_rows > 0 means the answer covers a partial view.
      parsed_rows: result.parsedRows,
      rejected_rows: result.rejectedRows,
    }),
  );
}

/** The assert tools' run + response shaping over the shared check runner. */
export async function runChecksResult(
  storageKey: string,
  checks: readonly TabularCheck[],
  format?: "csv" | "parquet",
): Promise<TabularToolResult> {
  const results = await runTabularChecks(storageKey, checks, format);
  const failed = results.filter((r) => !r.passed).length;
  return tabularTextResult(
    JSON.stringify({
      checks: results,
      passed: results.length - failed,
      failed,
      all_passed: failed === 0,
    }),
  );
}

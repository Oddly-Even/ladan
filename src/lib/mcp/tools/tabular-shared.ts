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

/**
 * One MCP text block — success or `isError` per the flag. Successful results
 * ALSO carry the same payload as `structuredContent` (house two-channel rule:
 * readable text and lossless data rendered from the same set), plus a `view`
 * discriminator the shared tabular-results MCP App keys its rendering off.
 * Error results are text-only `isError` — exempt from outputSchema validation.
 */
export type TabularToolResult = {
  content: [{ type: "text"; text: string }];
  structuredContent?: Record<string, unknown>;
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

/** Wire output of the inspect tools (success paths). */
export const TabularInspectOutputSchema = z.object({
  view: z.literal("inspect"),
  name: z.string(),
  kind: z.string(),
  sheet: z.object({
    name: z.string(),
    columns: z.array(
      z.object({
        name: z.string(),
        type: z.string(),
        profile: z
          .object({
            distinctCount: z.number(),
            values: z.array(z.string()).optional(),
            min: z.string().optional(),
            max: z.string().optional(),
          })
          .optional(),
      }),
    ),
    row_count: z.number(),
    rejected_rows: z.number().optional(),
    sample_rows: z.array(z.record(z.string(), z.unknown())),
  }),
  available_sheets: z.array(z.string()),
  query_alias: z.string(),
});

/** The inspect tools' response: cached schema + samples, no DuckDB roundtrip. */
export function inspectSheetResult(
  fileName: string,
  meta: TabularMetadata,
  sheet: Sheet,
): TabularToolResult {
  const payload = {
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
  };
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: { view: "inspect", ...payload },
  };
}

/**
 * Wire output of the query tools (success paths — errors are `isError` text,
 * exempt from validation). One flat shape covers both variants: a result set
 * (`columns`/`rows`) or an `explain` plan. `view` is the rendering
 * discriminator for the shared tabular-results MCP App.
 */
export const TabularQueryOutputSchema = z.object({
  view: z.literal("query"),
  columns: z.array(z.string()).optional(),
  rows: z.array(z.array(z.unknown())).optional(),
  returned_rows: z.number().optional(),
  truncated: z.boolean().optional(),
  row_limit: z.number().optional(),
  explain: z.string().optional(),
  parsed_rows: z.number(),
  rejected_rows: z.number(),
});

/**
 * The query tools' execute + response shaping. Runs inline or on the exec
 * worker per `EXEC_INLINE` (authorization already happened at the call site).
 * Bad SQL / timeout / OOM surfaces to the LLM verbatim (as `isError`) so it
 * can fix and retry; `explain` returns DuckDB's plan instead of executing.
 * Success results carry the identical payload as `structuredContent` (with
 * the `view` discriminator added) so MCP Apps hosts can render the grid; the
 * text channel is unchanged.
 */
export async function executeQueryResult(args: {
  storageKey: string;
  sql: string;
  explain?: boolean;
}): Promise<TabularToolResult> {
  let result;
  try {
    result = await executeTabularQuery(args);
  } catch (err) {
    // Across the worker boundary the concrete error class is lost, but the
    // message is preserved.
    const message = err instanceof Error ? err.message : String(err);
    return tabularTextResult(JSON.stringify({ error: message, sql: args.sql }), true);
  }

  if (args.explain) {
    // EXPLAIN rows are (key, plan-text) pairs; join into one plan string.
    const payload = {
      explain: result.rows.map((r) => r.map((c) => String(c)).join("\n")).join("\n"),
      parsed_rows: result.parsedRows,
      rejected_rows: result.rejectedRows,
    };
    return {
      content: [{ type: "text", text: JSON.stringify(payload) }],
      structuredContent: { view: "query", ...payload },
    };
  }
  const payload = {
    columns: result.columns,
    rows: result.rows,
    returned_rows: result.returnedRows,
    truncated: result.truncated,
    row_limit: tabularQueryLimits().rowLimit,
    // Coverage: how much of the file the query actually saw.
    // rejected_rows > 0 means the answer covers a partial view.
    parsed_rows: result.parsedRows,
    rejected_rows: result.rejectedRows,
  };
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: { view: "query", ...payload },
  };
}

/** Wire output of the assert tools (success paths). */
export const TabularChecksOutputSchema = z.object({
  view: z.literal("checks"),
  checks: z.array(
    z.object({
      name: z.string(),
      passed: z.boolean(),
      value: z.unknown().optional(),
    }),
  ),
  passed: z.number(),
  failed: z.number(),
  all_passed: z.boolean(),
});

/** The assert tools' run + response shaping over the shared check runner. */
export async function runChecksResult(
  storageKey: string,
  checks: readonly TabularCheck[],
): Promise<TabularToolResult> {
  const results = await runTabularChecks(storageKey, checks);
  const failed = results.filter((r) => !r.passed).length;
  const payload = {
    checks: results,
    passed: results.length - failed,
    failed,
    all_passed: failed === 0,
  };
  return {
    content: [{ type: "text", text: JSON.stringify(payload) }],
    structuredContent: { view: "checks", ...payload },
  };
}

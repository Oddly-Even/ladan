/**
 * `file_workbench_query_table` tool. Executes an LLM-supplied SQL statement
 * against a tabular (csv/xlsx) file uploaded in this session. The file is
 * exposed inside DuckDB as a temporary view named `t` — the LLM writes
 * `SELECT … FROM t WHERE …` without needing to know the on-disk path.
 *
 * Safety / execution: the SQL is fenced by the DuckDB lockdown barrage (SELECT
 * only, `enable_external_access=false`, memory/threads/timeout caps, all behind
 * `lock_configuration`) — see src/lib/files/tabular/duckdb.ts. Limits are
 * operator-tunable (`FILE_WORKBENCH_QUERY_*`). Execution runs inline or, when
 * `EXEC_INLINE` is off, on the `exec` worker so a native DuckDB crash/OOM can't
 * take the web tier down (process isolation). The CSV bytes are pulled through a
 * read-through temp cache. DuckDB errors return to the LLM verbatim so it can fix
 * syntax and retry. See docs/sandboxing.md.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import { executeTabularQuery } from "@/lib/files/tabular/execute-query";
import { tabularQueryLimits } from "@/lib/sandbox/limits";
import { assertSessionId, FileWorkbenchAuthError } from "../session-files/authorize";
import { FileRefSchema, parseFileRef } from "../session-files/file-ref";
import { loadAuthorizedTabularFile } from "./tabular-authorize";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const FILE_WORKBENCH_QUERY_TABLE_KIND = "file_workbench_query_table" as const;

const DEFAULT_DESCRIPTION =
  "Run a SQL query against a tabular file (csv/xlsx) uploaded in this session. The file is exposed as the table alias `t` — write SQL like `SELECT column FROM t WHERE …` or `SELECT department, SUM(salary) FROM t GROUP BY 1`. DuckDB SQL dialect. Call inspect_table first to discover column names + types. Results are capped at 500 rows; refine with LIMIT / WHERE / aggregates if `truncated: true`. The result reports coverage: `parsed_rows` is the table size the query ran over and `rejected_rows` counts CSV lines skipped as unparseable — when `rejected_rows` > 0, qualify your answer as covering the parsed subset.";

export const QueryTableInputSchema = z.object({
  file_id: FileRefSchema.describe(
    "file_id from ingest_urls / list_files. Composite '{name}#{uuid}' — pass it verbatim.",
  ),
  sql: z.string().min(1).max(10_000).describe("DuckDB SQL. Reference the data via the alias `t`."),
  explain: z
    .boolean()
    .optional()
    .describe(
      "Dry-run: validate the SQL and return DuckDB's EXPLAIN plan (with estimated cardinalities) instead of executing. Use before an expensive query to see what it would do.",
    ),
  // `z.preprocess` so the operator playground (which always submits a string)
  // can leave the field blank and have it round-trip as `undefined`.
  sheet: z
    .preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      z.string().min(1).max(200).optional(),
    )
    .describe(
      "Optional sheet name (xlsx only — csv files have a single sheet named 'Sheet1'). When omitted, the first sheet is queried.",
    ),
});

export type BuildQueryTableArgs = {
  toolName: string;
  title?: string;
  description?: string;
  ctx: ToolContext;
  /** When true, operate on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
};

export function buildQueryTableTool(args: BuildQueryTableArgs): ToolDefinition {
  const meta = TOOL_KIND_METADATA[FILE_WORKBENCH_QUERY_TABLE_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const annotations = meta.defaultAnnotations;
  const inputSchema = QueryTableInputSchema.shape;
  return {
    name: args.toolName,
    title,
    description,
    annotations,
    inputSchema,
    register(server: McpServer) {
      server.registerTool(
        args.toolName,
        { title, description, inputSchema, annotations },
        async (input, extra) => {
          try {
            const sessionId = args.skipSessionCheck ? undefined : assertSessionId(extra?.sessionId);
            const ref = parseFileRef(input.file_id);
            const file = await loadAuthorizedTabularFile(ref, args.ctx.mcpServerId, sessionId);

            const sheet =
              input.sheet === undefined
                ? file.tabularMetadata.sheets[0]
                : file.tabularMetadata.sheets.find((s) => s.name === input.sheet);
            if (!sheet) {
              const available = file.tabularMetadata.sheets.map((s) => s.name).join(", ");
              return {
                content: [
                  {
                    type: "text",
                    text: `sheet '${input.sheet}' not found in ${file.name}; available: ${available}`,
                  },
                ],
                isError: true,
              };
            }

            let result;
            try {
              // Runs inline or dispatches to the exec worker (process isolation)
              // per EXEC_INLINE; auth already happened above. Either way DuckDB
              // does the work in a throwaway, locked-down instance.
              result = await executeTabularQuery({
                storageKey: sheet.sheetStorageKey,
                sql: input.sql,
                explain: input.explain,
              });
            } catch (err) {
              // Bad SQL / timeout / OOM — surface the message to the LLM verbatim
              // so it can fix and retry. (Across the worker boundary the concrete
              // error class is lost, but the message is preserved.)
              const message = err instanceof Error ? err.message : String(err);
              return {
                content: [
                  { type: "text", text: JSON.stringify({ error: message, sql: input.sql }) },
                ],
                isError: true,
              };
            }

            if (input.explain) {
              // EXPLAIN rows are (key, plan-text) pairs; join into one plan string.
              const plan = result.rows.map((r) => r.map((c) => String(c)).join("\n")).join("\n");
              return {
                content: [
                  {
                    type: "text",
                    text: JSON.stringify({
                      explain: plan,
                      parsed_rows: result.parsedRows,
                      rejected_rows: result.rejectedRows,
                    }),
                  },
                ],
              };
            }
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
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
                },
              ],
            };
          } catch (err) {
            if (err instanceof FileWorkbenchAuthError) {
              return { content: [{ type: "text", text: err.message }], isError: true };
            }
            throw err;
          }
        },
      );
    },
  };
}

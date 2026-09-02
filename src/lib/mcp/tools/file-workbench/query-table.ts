/**
 * `file_workbench_query_table` tool. Executes an LLM-supplied SQL statement
 * against a tabular (csv/xlsx) file uploaded to this workspace. The file is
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
 * syntax and retry. Execution + response shaping are shared with the
 * collection-scoped `query_dataset` via `tabular-shared.ts`. See
 * docs/sandboxing.md.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import { FileWorkbenchAuthError } from "../session-files/authorize";
import { resolveWorkspaceForCall, WorkspaceIdInputSchema } from "../session-files/workspace";
import { FileRefSchema, parseFileRef } from "../session-files/file-ref";
import {
  executeQueryResult,
  resolveSheet,
  SheetInputSchema,
  TabularQueryOutputSchema,
  tabularTextResult,
} from "../tabular-shared";
import { registerTabularResultsApp, TABULAR_RESULTS_RESOURCE_URI } from "../tabular-results-app";
import { loadAuthorizedTabularFile } from "./tabular-authorize";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const FILE_WORKBENCH_QUERY_TABLE_KIND = "file_workbench_query_table" as const;

const DEFAULT_DESCRIPTION =
  "Run a SQL query against a tabular file (csv/xlsx) uploaded to this workspace. The file is exposed as the table alias `t` — write SQL like `SELECT column FROM t WHERE …` or `SELECT department, SUM(salary) FROM t GROUP BY 1`. DuckDB SQL dialect. Call inspect_table first to discover column names + types. Results are capped at 500 rows; refine with LIMIT / WHERE / aggregates if `truncated: true`. The result reports coverage: `parsed_rows` is the table size the query ran over and `rejected_rows` counts CSV lines skipped as unparseable — when `rejected_rows` > 0, qualify your answer as covering the parsed subset.";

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
  sheet: SheetInputSchema,
  workspace_id: WorkspaceIdInputSchema,
});

export type BuildQueryTableArgs = {
  toolName: string;
  title?: string;
  description?: string;
  ctx: ToolContext;
  /** When true, operate on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
  /**
   * Opt-in (`resultUi` runtime policy): attach the interactive tabular-results
   * MCP App. Only the `_meta.ui.resourceUri` advertisement and the `ui://`
   * resource are gated — text and `structuredContent` are emitted regardless.
   */
  resultUi?: boolean;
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
    outputSchema: TabularQueryOutputSchema,
    register(server: McpServer) {
      if (args.resultUi) registerTabularResultsApp(server);
      server.registerTool(
        args.toolName,
        {
          title,
          description,
          inputSchema,
          outputSchema: TabularQueryOutputSchema.shape,
          annotations,
          ...(args.resultUi
            ? { _meta: { ui: { resourceUri: TABULAR_RESULTS_RESOURCE_URI } } }
            : {}),
        },
        async (input, extra) => {
          try {
            const workspaceId = await resolveWorkspaceForCall({
              requested: input.workspace_id,
              extra,
              ctx: args.ctx,
              skipSessionCheck: args.skipSessionCheck,
            });
            const ref = parseFileRef(input.file_id);
            const file = await loadAuthorizedTabularFile(ref, args.ctx.mcpServerId, workspaceId);
            const resolved = resolveSheet(file.tabularMetadata, file.name, input.sheet);
            if ("error" in resolved) return tabularTextResult(resolved.error, true);
            return await executeQueryResult({
              storageKey: resolved.sheet.sheetStorageKey,
              sql: input.sql,
              explain: input.explain,
            });
          } catch (err) {
            if (err instanceof FileWorkbenchAuthError) {
              return tabularTextResult(err.message, true);
            }
            throw err;
          }
        },
      );
    },
  };
}

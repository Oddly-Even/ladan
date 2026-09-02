/**
 * `file_workbench_assert_table` tool. Declares and verifies invariants over a
 * tabular (csv/xlsx) file — a cheap oracle for quantitative claims, the analog
 * of a compiler for code. Each check is a SELECT whose first cell must
 * evaluate to boolean `true`:
 *
 *   { name: "no null salaries",  sql: "SELECT COUNT(*) = 0 FROM t WHERE salary IS NULL" }
 *   { name: "rows sum to total", sql: "SELECT SUM(amount) = 1234567 FROM t" }
 *   { name: "key is unique",     sql: "SELECT COUNT(*) = COUNT(DISTINCT id) FROM t" }
 *
 * Anything other than `true` — `false`, NULL (e.g. an aggregate over zero
 * rows), or a SQL error — fails that check; the actual value or error message
 * is reported so the model can see *why*. One failing check never aborts the
 * batch: every check runs and the result carries the full pass/fail map.
 *
 * Execution reuses the exact `query_table` machinery (the hardened DuckDB
 * sandbox, inline or on the exec worker per `EXEC_INLINE`); the check runner
 * and response shape are shared with the collection-scoped `assert_dataset`
 * via `tabular-shared.ts`.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import type { TabularCheckResult } from "@/lib/files/tabular/run-checks";
import { FileWorkbenchAuthError } from "../session-files/authorize";
import { resolveWorkspaceForCall, WorkspaceIdInputSchema } from "../session-files/workspace";
import { FileRefSchema, parseFileRef } from "../session-files/file-ref";
import {
  resolveSheet,
  runChecksResult,
  SheetInputSchema,
  TabularChecksOutputSchema,
  tabularTextResult,
} from "../tabular-shared";
import { registerTabularResultsApp, TABULAR_RESULTS_RESOURCE_URI } from "../tabular-results-app";
import { loadAuthorizedTabularFile } from "./tabular-authorize";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const FILE_WORKBENCH_ASSERT_TABLE_KIND = "file_workbench_assert_table" as const;

const MAX_CHECKS = 20;

const DEFAULT_DESCRIPTION =
  "Verify invariants over a tabular file (csv/xlsx) uploaded to this workspace — the self-check companion to query_table. Each check is a DuckDB SELECT against the alias `t` whose FIRST cell must evaluate to boolean true, e.g. `SELECT COUNT(*) = 0 FROM t WHERE salary IS NULL` (no nulls), `SELECT COUNT(*) = COUNT(DISTINCT id) FROM t` (key unique), `SELECT SUM(part) = SUM(total) FROM t` (sums reconcile). Returns pass/fail per check with the actual value on failure. Use it to catch your own drift before reporting numbers: declare what must hold, assert it, and only then state the conclusion.";

const CheckSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(200)
    .describe("Short label for the invariant, e.g. 'no null salaries'."),
  sql: z
    .string()
    .min(1)
    .max(10_000)
    .describe("DuckDB SELECT against alias `t` whose first cell is a boolean (true = pass)."),
});

export const AssertTableInputSchema = z.object({
  file_id: FileRefSchema.describe(
    "file_id from ingest_urls / list_files. Composite '{name}#{uuid}' — pass it verbatim.",
  ),
  checks: z
    .array(CheckSchema)
    .min(1)
    .max(MAX_CHECKS)
    .describe(
      `Invariants to verify (1-${MAX_CHECKS}). All checks run; one failure never aborts the batch.`,
    ),
  sheet: SheetInputSchema,
  workspace_id: WorkspaceIdInputSchema,
});

export type AssertCheckResult = TabularCheckResult;

export type BuildAssertTableArgs = {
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

export function buildAssertTableTool(args: BuildAssertTableArgs): ToolDefinition {
  const meta = TOOL_KIND_METADATA[FILE_WORKBENCH_ASSERT_TABLE_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const annotations = meta.defaultAnnotations;
  const inputSchema = AssertTableInputSchema.shape;
  return {
    name: args.toolName,
    title,
    description,
    annotations,
    inputSchema,
    outputSchema: TabularChecksOutputSchema,
    register(server: McpServer) {
      if (args.resultUi) registerTabularResultsApp(server);
      server.registerTool(
        args.toolName,
        {
          title,
          description,
          inputSchema,
          outputSchema: TabularChecksOutputSchema.shape,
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
            return await runChecksResult(resolved.sheet.sheetStorageKey, input.checks);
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

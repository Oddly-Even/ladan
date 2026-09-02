/**
 * `file_workbench_inspect_table` tool. Returns the cached schema, row count,
 * and a small sample of rows for a tabular (csv/xlsx) file. Pure metadata
 * read — no DuckDB roundtrip — because the ingest path persists everything
 * the LLM needs into `uploaded_file.tabular_metadata`. Response shaping is
 * shared with the collection-scoped `inspect_dataset` via `tabular-shared.ts`.
 *
 * The host LLM calls this first to discover the column names + types, then
 * calls `query_table` with a SQL statement against the alias `t`.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import { FileWorkbenchAuthError } from "../session-files/authorize";
import { resolveWorkspaceForCall, WorkspaceIdInputSchema } from "../session-files/workspace";
import { FileRefSchema, parseFileRef } from "../session-files/file-ref";
import {
  inspectSheetResult,
  resolveSheet,
  SheetInputSchema,
  TabularInspectOutputSchema,
  tabularTextResult,
} from "../tabular-shared";
import { registerTabularResultsApp, TABULAR_RESULTS_RESOURCE_URI } from "../tabular-results-app";
import { loadAuthorizedTabularFile } from "./tabular-authorize";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const FILE_WORKBENCH_INSPECT_TABLE_KIND = "file_workbench_inspect_table" as const;

const DEFAULT_DESCRIPTION =
  "Inspect a tabular file (csv/xlsx) uploaded to this workspace. Returns column names + types, row count, up to 5 sample rows, and a per-column value `profile`: low-cardinality columns list their exact distinct `values`, wider numeric/date columns give a `min`/`max` range, and every column reports its `distinctCount`. Use the profile to learn the real filter values directly — you do NOT need separate SELECT DISTINCT / MIN-MAX probe queries. Call this before query_table so you know the schema and exact values, then write valid SQL against the alias `t`.";

export const InspectTableInputSchema = z.object({
  file_id: FileRefSchema.describe(
    "file_id from ingest_urls / list_files. Composite '{name}#{uuid}' — pass it verbatim.",
  ),
  sheet: SheetInputSchema,
  workspace_id: WorkspaceIdInputSchema,
});

export type BuildInspectTableArgs = {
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

export function buildInspectTableTool(args: BuildInspectTableArgs): ToolDefinition {
  const meta = TOOL_KIND_METADATA[FILE_WORKBENCH_INSPECT_TABLE_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const annotations = meta.defaultAnnotations;
  const inputSchema = InspectTableInputSchema.shape;
  return {
    name: args.toolName,
    title,
    description,
    annotations,
    inputSchema,
    outputSchema: TabularInspectOutputSchema,
    register(server: McpServer) {
      if (args.resultUi) registerTabularResultsApp(server);
      server.registerTool(
        args.toolName,
        {
          title,
          description,
          inputSchema,
          outputSchema: TabularInspectOutputSchema.shape,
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
            return inspectSheetResult(file.name, file.tabularMetadata, resolved.sheet);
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

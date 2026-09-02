/**
 * `query_dataset` tool kind — DuckDB SQL over a tabular file in a collection.
 * The collection-scoped mirror of the workbench `query_table`: same hardened
 * DuckDB lockdown (SELECT only, no external access, memory/threads/timeout
 * caps), same inline-vs-exec-worker dispatch, same read-through CSV cache —
 * all via the shared `executeQueryResult` (`tabular-shared.ts`). Only the
 * authorization differs: the file must be collection-owned and inside the
 * tool's (grant-clamped) collection set. See docs/sandboxing.md.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import {
  executeQueryResult,
  resolveSheet,
  SheetInputSchema,
  TabularQueryOutputSchema,
  tabularTextResult,
} from "../tabular-shared";
import { registerTabularResultsApp, TABULAR_RESULTS_RESOURCE_URI } from "../tabular-results-app";
import { CollectionTableAuthError, resolveAuthorizedCollectionTable } from "./authorize";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const QUERY_DATASET_KIND = "query_dataset";

export const QueryDatasetConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
});
export type QueryDatasetConfig = z.infer<typeof QueryDatasetConfigSchema>;

const DEFAULT_DESCRIPTION =
  "Run a SQL query against a tabular dataset (csv/xlsx) in this knowledge base. The dataset is exposed as the table alias `t` — write SQL like `SELECT column FROM t WHERE …` or `SELECT municipality, SUM(value) FROM t GROUP BY 1`. DuckDB SQL dialect. Call list_datasets to find datasets and inspect_dataset to learn the columns first. Results are capped at 500 rows; refine with LIMIT / WHERE / aggregates if `truncated: true`. The result reports coverage: `parsed_rows` is the table size the query ran over and `rejected_rows` counts CSV lines skipped as unparseable — when `rejected_rows` > 0, qualify your answer as covering the parsed subset.";

export const QueryDatasetInputSchema = z.object({
  file_id: z
    .string()
    .min(1)
    .describe(
      "The dataset's file_id from list_datasets (the composite '{name}#{uuid}'), or simply its filename — either works.",
    ),
  sql: z.string().min(1).max(10_000).describe("DuckDB SQL. Reference the data via the alias `t`."),
  explain: z
    .boolean()
    .optional()
    .describe(
      "Dry-run: validate the SQL and return DuckDB's EXPLAIN plan (with estimated cardinalities) instead of executing. Use before an expensive query to see what it would do.",
    ),
  sheet: SheetInputSchema,
});

export type BuildQueryDatasetArgs = {
  toolName: string;
  title?: string;
  description?: string;
  config: QueryDatasetConfig;
  /**
   * Opt-in (`resultUi` runtime policy): attach the interactive tabular-results
   * MCP App. Only the `_meta.ui.resourceUri` advertisement and the `ui://`
   * resource are gated — text and `structuredContent` are emitted regardless.
   */
  resultUi?: boolean;
};

export function buildQueryDatasetTool(args: BuildQueryDatasetArgs): ToolDefinition {
  const meta = TOOL_KIND_METADATA[QUERY_DATASET_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const annotations = meta.defaultAnnotations;
  const inputSchema = QueryDatasetInputSchema.shape;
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
        async (input) => {
          try {
            const file = await resolveAuthorizedCollectionTable(
              input.file_id,
              args.config.collectionIds,
            );
            const resolved = resolveSheet(file.tabularMetadata, file.name, input.sheet);
            if ("error" in resolved) return tabularTextResult(resolved.error, true);
            return await executeQueryResult({
              storageKey: resolved.sheet.sheetStorageKey,
              sql: input.sql,
              explain: input.explain,
            });
          } catch (err) {
            if (err instanceof CollectionTableAuthError) {
              return tabularTextResult(err.message, true);
            }
            throw err;
          }
        },
      );
    },
  };
}

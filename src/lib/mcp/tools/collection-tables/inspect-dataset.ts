/**
 * `inspect_dataset` tool kind — schema + sample rows for a tabular file in a
 * collection. The collection-scoped mirror of the workbench `inspect_table`:
 * pure metadata read from `uploaded_file.tabular_metadata`, no DuckDB
 * roundtrip. The LLM calls this before query_dataset to learn the columns.
 * Response shaping is shared with the workbench tool via `tabular-shared.ts`.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import {
  inspectSheetResult,
  resolveSheet,
  SheetInputSchema,
  tabularTextResult,
} from "../tabular-shared";
import { CollectionTableAuthError, resolveAuthorizedCollectionTable } from "./authorize";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const INSPECT_DATASET_KIND = "inspect_dataset";

export const InspectDatasetConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
});
export type InspectDatasetConfig = z.infer<typeof InspectDatasetConfigSchema>;

const DEFAULT_DESCRIPTION =
  "Inspect a tabular dataset (csv/xlsx) in this knowledge base. Returns column names + types, row count, up to 5 sample rows, and a per-column value `profile`: low-cardinality columns list their exact distinct `values` (e.g. the municipalities, categories, or years present), wider numeric/date columns give a `min`/`max` range, and every column reports its `distinctCount`. Use the profile to learn the real filter values and a dataset's coverage directly — you do NOT need separate SELECT DISTINCT / MIN-MAX probe queries. Call this before query_dataset so you know the schema and exact values, then write valid SQL against the alias `t`. Get the file_id from list_datasets.";

export const InspectDatasetInputSchema = z.object({
  file_id: z
    .string()
    .min(1)
    .describe(
      "The dataset's file_id from list_datasets (the composite '{name}#{uuid}'), or simply its filename — either works.",
    ),
  sheet: SheetInputSchema,
});

export type BuildInspectDatasetArgs = {
  toolName: string;
  title?: string;
  description?: string;
  config: InspectDatasetConfig;
};

export function buildInspectDatasetTool(args: BuildInspectDatasetArgs): ToolDefinition {
  const meta = TOOL_KIND_METADATA[INSPECT_DATASET_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const annotations = meta.defaultAnnotations;
  const inputSchema = InspectDatasetInputSchema.shape;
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
        async (input) => {
          try {
            const file = await resolveAuthorizedCollectionTable(
              input.file_id,
              args.config.collectionIds,
            );
            const resolved = resolveSheet(file.tabularMetadata, file.name, input.sheet);
            if ("error" in resolved) return tabularTextResult(resolved.error, true);
            return inspectSheetResult(file.name, file.tabularMetadata, resolved.sheet);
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

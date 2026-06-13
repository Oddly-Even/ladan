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
import { FileRefSchema, parseFileRef } from "../session-files/file-ref";
import {
  inspectSheetResult,
  resolveSheet,
  SheetInputSchema,
  tabularTextResult,
} from "../tabular-shared";
import { CollectionTableAuthError, loadAuthorizedCollectionTable } from "./authorize";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const INSPECT_DATASET_KIND = "inspect_dataset";

export const InspectDatasetConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
});
export type InspectDatasetConfig = z.infer<typeof InspectDatasetConfigSchema>;

const DEFAULT_DESCRIPTION =
  "Inspect a tabular dataset (csv/xlsx/parquet) in this knowledge base. Returns column names + types, row count, and up to 5 sample rows. Call this before query_dataset so you know the schema and can write valid SQL against the alias `t`. Get the file_id from list_datasets.";

export const InspectDatasetInputSchema = z.object({
  file_id: FileRefSchema.describe(
    "file_id from list_datasets. Composite '{name}#{uuid}' — pass it verbatim.",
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
            const ref = parseFileRef(input.file_id);
            const file = await loadAuthorizedCollectionTable(ref, args.config.collectionIds);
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

/**
 * `list_datasets` tool kind — discovery for the collection-scoped tabular
 * tools. Tabular (csv/xlsx/parquet) files skip the chunk/embed pipeline, so
 * browse_documents / search_knowledge never see them; this listing is how the
 * LLM finds out what tables exist before calling inspect/query/assert_dataset.
 * Pure metadata read from `uploaded_file.tabular_metadata` — no DuckDB.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import { buildFileRef } from "../session-files/file-ref";
import { listCollectionTables } from "./authorize";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const LIST_DATASETS_KIND = "list_datasets";

export const ListDatasetsConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
});
export type ListDatasetsConfig = z.infer<typeof ListDatasetsConfigSchema>;

const MAX_LISTED = 200;

const DEFAULT_DESCRIPTION =
  "List the tabular datasets (csv/xlsx/parquet files) available in this knowledge base. Datasets are queryable tables, NOT searchable text — they never appear in search results. Returns one record per dataset with its `file_id` (pass it verbatim to inspect_dataset / query_dataset / assert_dataset), sheet names, and row/column counts. Call this first when a question needs numbers, statistics, or aggregations over structured data.";

export const ListDatasetsInputSchema = z.object({
  name_contains: z
    .string()
    .min(1)
    .max(256)
    .optional()
    .describe("Only datasets whose file name contains this substring (case-insensitive)."),
});

export type BuildListDatasetsArgs = {
  toolName: string;
  title?: string;
  description?: string;
  config: ListDatasetsConfig;
};

export function buildListDatasetsTool(args: BuildListDatasetsArgs): ToolDefinition {
  const meta = TOOL_KIND_METADATA[LIST_DATASETS_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const annotations = meta.defaultAnnotations;
  const inputSchema = ListDatasetsInputSchema.shape;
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
          const all = await listCollectionTables(args.config.collectionIds);
          const needle = input.name_contains?.toLowerCase();
          const matching = needle ? all.filter((t) => t.name.toLowerCase().includes(needle)) : all;
          const page = matching.slice(0, MAX_LISTED);
          return {
            content: [
              {
                type: "text",
                text: JSON.stringify({
                  total_count: matching.length,
                  truncated: matching.length > page.length,
                  datasets: page.map((t) => ({
                    file_id: buildFileRef(t.id, t.name),
                    name: t.name,
                    kind: t.tabularMetadata.kind,
                    sheets: t.tabularMetadata.sheets.map((s) => ({
                      name: s.name,
                      row_count: s.rowCount,
                      column_count: s.columns.length,
                    })),
                    created_at: t.createdAt.toISOString(),
                  })),
                }),
              },
            ],
          };
        },
      );
    },
  };
}

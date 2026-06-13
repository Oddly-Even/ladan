/**
 * `assert_dataset` tool kind — declared-invariant verification over a tabular
 * file in a collection. The collection-scoped mirror of the workbench
 * `assert_table`; the check semantics (SELECT whose first cell must be `true`,
 * one failure never aborts the batch) and the response shape are shared via
 * `runChecksResult` (`tabular-shared.ts`).
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import { FileRefSchema, parseFileRef } from "../session-files/file-ref";
import {
  resolveSheet,
  runChecksResult,
  sheetFormat,
  SheetInputSchema,
  tabularTextResult,
} from "../tabular-shared";
import { CollectionTableAuthError, loadAuthorizedCollectionTable } from "./authorize";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const ASSERT_DATASET_KIND = "assert_dataset";

export const AssertDatasetConfigSchema = z.object({
  collectionIds: z.array(z.uuid()).min(1),
});
export type AssertDatasetConfig = z.infer<typeof AssertDatasetConfigSchema>;

const MAX_CHECKS = 20;

const DEFAULT_DESCRIPTION =
  "Verify invariants over a tabular dataset (csv/xlsx/parquet) in this knowledge base — the self-check companion to query_dataset. Each check is a DuckDB SELECT against the alias `t` whose FIRST cell must evaluate to boolean true, e.g. `SELECT COUNT(*) = 0 FROM t WHERE value IS NULL` (no nulls), `SELECT COUNT(*) = COUNT(DISTINCT id) FROM t` (key unique). Returns pass/fail per check with the actual value on failure. Use it to catch your own drift before reporting numbers: declare what must hold, assert it, and only then state the conclusion.";

const CheckSchema = z.object({
  name: z
    .string()
    .min(1)
    .max(200)
    .describe("Short label for the invariant, e.g. 'no null values'."),
  sql: z
    .string()
    .min(1)
    .max(10_000)
    .describe("DuckDB SELECT against alias `t` whose first cell is a boolean (true = pass)."),
});

export const AssertDatasetInputSchema = z.object({
  file_id: FileRefSchema.describe(
    "file_id from list_datasets. Composite '{name}#{uuid}' — pass it verbatim.",
  ),
  checks: z
    .array(CheckSchema)
    .min(1)
    .max(MAX_CHECKS)
    .describe(
      `Invariants to verify (1-${MAX_CHECKS}). All checks run; one failure never aborts the batch.`,
    ),
  sheet: SheetInputSchema,
});

export type BuildAssertDatasetArgs = {
  toolName: string;
  title?: string;
  description?: string;
  config: AssertDatasetConfig;
};

export function buildAssertDatasetTool(args: BuildAssertDatasetArgs): ToolDefinition {
  const meta = TOOL_KIND_METADATA[ASSERT_DATASET_KIND]!;
  const title = args.title ?? meta.defaultTitle;
  const description = args.description ?? DEFAULT_DESCRIPTION;
  const annotations = meta.defaultAnnotations;
  const inputSchema = AssertDatasetInputSchema.shape;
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
            return await runChecksResult(
              resolved.sheet.sheetStorageKey,
              input.checks,
              sheetFormat(file.tabularMetadata),
            );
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

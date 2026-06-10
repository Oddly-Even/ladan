/**
 * `file_workbench_inspect_table` tool. Returns the cached schema, row count,
 * and a small sample of rows for a tabular (csv/xlsx) file. Pure metadata
 * read — no DuckDB roundtrip — because the ingest path persists everything
 * the LLM needs into `uploaded_file.tabular_metadata`.
 *
 * The host LLM calls this first to discover the column names + types, then
 * calls `query_table` with a SQL statement against the alias `t`.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import { assertSessionId, FileWorkbenchAuthError } from "../session-files/authorize";
import { FileRefSchema, parseFileRef } from "../session-files/file-ref";
import { loadAuthorizedTabularFile } from "./tabular-authorize";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const FILE_WORKBENCH_INSPECT_TABLE_KIND = "file_workbench_inspect_table" as const;

const DEFAULT_DESCRIPTION =
  "Inspect a tabular file (csv/xlsx) uploaded in this session. Returns column names + types, row count, and up to 5 sample rows. Call this before query_table so you know the schema and can write valid SQL against the alias `t`.";

export const InspectTableInputSchema = z.object({
  file_id: FileRefSchema.describe(
    "file_id from ingest_urls / list_files. Composite '{name}#{uuid}' — pass it verbatim.",
  ),
  // `z.preprocess` so the operator playground (which always submits a string)
  // can leave the field blank and have it round-trip as `undefined`. LLM
  // callers either omit the key entirely or send a real name.
  sheet: z
    .preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      z.string().min(1).max(200).optional(),
    )
    .describe(
      "Optional sheet name (xlsx only — csv files have a single sheet named 'Sheet1'). When omitted, the first sheet is returned.",
    ),
});

export type BuildInspectTableArgs = {
  toolName: string;
  title?: string;
  description?: string;
  ctx: ToolContext;
  /** When true, operate on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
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
              throw new FileWorkbenchAuthError(
                `sheet '${input.sheet}' not found in ${file.name}; available: ${available}`,
              );
            }

            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    name: file.name,
                    kind: file.tabularMetadata.kind,
                    sheet: {
                      name: sheet.name,
                      columns: sheet.columns,
                      row_count: sheet.rowCount,
                      // Lines skipped at ingest as unparseable. Absent on rows
                      // ingested before the coverage envelope existed.
                      ...(sheet.rejectedRows !== undefined
                        ? { rejected_rows: sheet.rejectedRows }
                        : {}),
                      sample_rows: sheet.sampleRows,
                    },
                    available_sheets: file.tabularMetadata.sheets.map((s) => s.name),
                    query_alias: "t",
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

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
 * Execution reuses the exact `query_table` machinery: the same hardened
 * DuckDB sandbox (SELECT-only, lockdown barrage, timeout/memory caps) via
 * `executeTabularQuery`, inline or on the exec worker per `EXEC_INLINE`.
 */
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ToolDefinition } from "@/lib/mcp/types";
import type { ToolContext } from "@/lib/mcp/templates/types";
import { executeTabularQuery } from "@/lib/files/tabular/execute-query";
import { assertSessionId, FileWorkbenchAuthError } from "../session-files/authorize";
import { FileRefSchema, parseFileRef } from "../session-files/file-ref";
import { loadAuthorizedTabularFile } from "./tabular-authorize";
import { TOOL_KIND_METADATA } from "../tool-metadata";

export const FILE_WORKBENCH_ASSERT_TABLE_KIND = "file_workbench_assert_table" as const;

const MAX_CHECKS = 20;

const DEFAULT_DESCRIPTION =
  "Verify invariants over a tabular file (csv/xlsx) uploaded in this session — the self-check companion to query_table. Each check is a DuckDB SELECT against the alias `t` whose FIRST cell must evaluate to boolean true, e.g. `SELECT COUNT(*) = 0 FROM t WHERE salary IS NULL` (no nulls), `SELECT COUNT(*) = COUNT(DISTINCT id) FROM t` (key unique), `SELECT SUM(part) = SUM(total) FROM t` (sums reconcile). Returns pass/fail per check with the actual value on failure. Use it to catch your own drift before reporting numbers: declare what must hold, assert it, and only then state the conclusion.";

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
  // `z.preprocess` so the operator playground (which always submits a string)
  // can leave the field blank and have it round-trip as `undefined`.
  sheet: z
    .preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? undefined : v),
      z.string().min(1).max(200).optional(),
    )
    .describe(
      "Optional sheet name (xlsx only — csv files have a single sheet named 'Sheet1'). When omitted, the first sheet is checked.",
    ),
});

export type AssertCheckResult = {
  name: string;
  passed: boolean;
  /** The first cell the check produced, when it ran but wasn't `true`. */
  value?: unknown;
  /** SQL/timeout error message, when the check failed to run at all. */
  error?: string;
};

export type BuildAssertTableArgs = {
  toolName: string;
  title?: string;
  description?: string;
  ctx: ToolContext;
  /** When true, operate on host-scoped files (no session required). */
  skipSessionCheck?: boolean;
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

            // Sequential on purpose: each check is its own throwaway DuckDB
            // instance (or exec-worker job); fanning out N at once would let a
            // single tool call multiply the per-query memory cap by N.
            const results: AssertCheckResult[] = [];
            for (const check of input.checks) {
              try {
                const result = await executeTabularQuery({
                  storageKey: sheet.sheetStorageKey,
                  sql: check.sql,
                });
                const value: unknown = result.rows[0]?.[0];
                if (value === true) {
                  results.push({ name: check.name, passed: true });
                } else {
                  results.push({ name: check.name, passed: false, value: value ?? null });
                }
              } catch (err) {
                const message = err instanceof Error ? err.message : String(err);
                results.push({ name: check.name, passed: false, error: message });
              }
            }

            const failed = results.filter((r) => !r.passed).length;
            return {
              content: [
                {
                  type: "text",
                  text: JSON.stringify({
                    checks: results,
                    passed: results.length - failed,
                    failed,
                    all_passed: failed === 0,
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

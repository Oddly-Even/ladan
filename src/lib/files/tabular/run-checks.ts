/**
 * Shared invariant-check runner for the assert tools (`assert_table` on the
 * file workbench, `assert_dataset` on collections). Each check is a DuckDB
 * SELECT whose first cell must evaluate to boolean `true`; anything else —
 * `false`, NULL, or a SQL error — fails that check with the actual value or
 * error message attached. One failing check never aborts the batch.
 *
 * Sequential on purpose: each check is its own throwaway DuckDB instance (or
 * exec-worker job); fanning out N at once would let a single tool call
 * multiply the per-query memory cap by N.
 */
import { executeTabularQuery } from "./execute-query";

export type TabularCheck = { name: string; sql: string };

export type TabularCheckResult = {
  name: string;
  passed: boolean;
  /** The first cell the check produced, when it ran but wasn't `true`. */
  value?: unknown;
  /** SQL/timeout error message, when the check failed to run at all. */
  error?: string;
};

export async function runTabularChecks(
  storageKey: string,
  checks: readonly TabularCheck[],
  format?: "csv" | "parquet",
): Promise<TabularCheckResult[]> {
  const results: TabularCheckResult[] = [];
  for (const check of checks) {
    try {
      const result = await executeTabularQuery({ storageKey, format, sql: check.sql });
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
  return results;
}

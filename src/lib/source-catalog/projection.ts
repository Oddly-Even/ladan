/**
 * Dataset projections — the custom-mapping layer on top of the built-in
 * adapters (`./providers/`).
 *
 * An adapter (provider) owns the *fetch + base normalize*: it knows the
 * upstream API (Kolada, SCB, ...) and emits a raw, faithful CSV. A
 * **projection** is the optional, per-deployment *reshape* on top — select
 * columns, derive new ones, rename, filter, recode — expressed as a sandboxed
 * pure QuickJS saved function (`tier: "pure"`), not first-party code. The split
 * is deliberate: we do NOT want every source shape to be a user-defined
 * function (adapters stay built-in and reviewed), but the last-mile curation an
 * operator wants for *their* questions is exactly what a small, safe, function
 * captures well.
 *
 * A projection maps rows to rows (relational projection + derivation), so it
 * batches cleanly and runs inside the pure-tier sandbox (no host bindings, no
 * tool calls, deterministic). Cross-row aggregation (pivots, group-by) is NOT
 * this layer's job — that belongs in DuckDB at query time, where the engine is
 * built for it. Keeping projections row-wise is what lets us batch under the
 * sandbox output cap.
 *
 * The derived rows land as their own collection-owned dataset file (a distinct
 * `externalId`), so the raw pull stays intact and queryable alongside the
 * projection. See docs/rfcs/curated-parquet-datasets.md.
 */
import Papa from "papaparse";
import { z } from "zod";
import {
  runPureFunction,
  savedFunctionSchema,
  type SavedFunction,
} from "@/lib/codemode/saved-functions";
import type { SandboxLimits } from "@/lib/codemode/quickjs-executor";
import type { DatasetPullFile } from "./providers/types";

/** A parsed tabular row. CSV cells arrive as strings; a projection coerces. */
export type TabularRow = Record<string, string>;
/** A projected row. Cells may be coerced to number/boolean; null = empty cell. */
export type ProjectedRow = Record<string, string | number | boolean | null>;

/**
 * Pure-function projection run at pull time on the file-ingest worker (off the
 * request path), so the profile is more generous than the 100 ms host-hook
 * default in `saved-functions.ts`. Still bounded: the batch size keeps each
 * call's input and output well under `maxOutputBytes`, and `maxToolCalls: 0` is
 * re-asserted by `runPureFunction` regardless.
 */
export const PROJECTION_LIMITS: Partial<SandboxLimits> = {
  timeoutMs: 2_000,
  memoryLimitMb: 64,
  maxOutputBytes: 4_000_000,
  maxToolCalls: 0,
};

/** Rows handed to one sandbox call. Bounds per-call input/output size. */
const DEFAULT_BATCH_SIZE = 250;

export const ProjectionSpecSchema = z.object({
  /**
   * Stable id within the source. The derived file's upsert identity is
   * `${sourceExternalId}::${id}`, so a projection refresh replaces in place.
   */
  id: z
    .string()
    .min(1)
    .max(64)
    .regex(/^[a-z0-9][a-z0-9-]*$/, "lowercase slug"),
  /** Operator-visible file name for the derived dataset, e.g. `kolada-per-capita.csv`. */
  outputFileName: z.string().min(1).max(200),
  /**
   * Which pulled files this projection maps over: an `externalId` prefix, or
   * `"*"` for all. A Kolada source emits one file per KPI group, so a
   * projection usually targets `"kolada:"` or one specific group.
   */
  appliesToPrefix: z.string().min(1).max(200).default("*"),
  /** The mapping. Must be tier `pure`; receives `{ rows }`, returns rows. */
  fn: savedFunctionSchema,
  batchSize: z.number().int().min(1).max(5_000).optional(),
});
export type ProjectionSpec = z.infer<typeof ProjectionSpecSchema>;

/** Parse the optional `config.projections` array off a dataset source config. */
export const ProjectionsConfigSchema = z.object({
  projections: z.array(ProjectionSpecSchema).max(20).optional(),
});

/** Parse a CSV buffer into header-keyed string rows (no type coercion). */
export function parseCsvRows(csv: Buffer | string): TabularRow[] {
  const text = typeof csv === "string" ? csv : csv.toString("utf8");
  const parsed = Papa.parse<TabularRow>(text, {
    header: true,
    skipEmptyLines: true,
    dynamicTyping: false,
  });
  return parsed.data.filter((r) => r && typeof r === "object");
}

/**
 * Serialize projected rows to a CSV buffer. The header is the union of keys in
 * order of first appearance, so a projection that adds a column on some rows
 * still produces a rectangular file.
 */
export function projectedRowsToCsv(rows: ProjectedRow[]): Buffer {
  const columns: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        columns.push(key);
      }
    }
  }
  const csv = Papa.unparse(
    { fields: columns, data: rows.map((r) => columns.map((c) => r[c] ?? null)) },
    { newline: "\n" },
  );
  return Buffer.from(csv + "\n", "utf8");
}

/** Output of a projection element must be a flat object (one row). */
function isProjectedRow(value: unknown): value is ProjectedRow {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value as Record<string, unknown>).every(
    (v) => v === null || ["string", "number", "boolean"].includes(typeof v),
  );
}

/**
 * Unwrap the two accepted return shapes — a bare `Row[]` or `{ rows: Row[] }` —
 * and validate every element is a flat row. A loose shape is a hard error: a
 * malformed projection must not silently drop or corrupt rows.
 */
function coerceProjectionOutput(result: unknown): ProjectedRow[] {
  const rows = Array.isArray(result)
    ? result
    : result && typeof result === "object" && Array.isArray((result as { rows?: unknown }).rows)
      ? (result as { rows: unknown[] }).rows
      : null;
  if (rows === null) {
    throw new Error("projection must return an array of rows or { rows: [...] }");
  }
  return rows.map((row, i) => {
    if (!isProjectedRow(row)) {
      throw new Error(`projection row ${i} is not a flat object of scalar/null values`);
    }
    return row;
  });
}

export type ProjectionResult = { ok: true; rows: ProjectedRow[] } | { ok: false; error: string };

/**
 * Run a pure projection over rows, batched so each sandbox call stays under the
 * output cap. The function sees `{ rows }` (one batch) and returns the projected
 * rows for that batch; results concatenate in order. A failure in any batch
 * fails the whole projection (partial output would be a silent data hazard).
 */
export async function runProjection(
  fn: SavedFunction,
  rows: TabularRow[],
  opts: { batchSize?: number; limits?: Partial<SandboxLimits> } = {},
): Promise<ProjectionResult> {
  if (fn.tier !== "pure") {
    return { ok: false, error: `projection function must be tier 'pure', got '${fn.tier}'` };
  }
  const batchSize = opts.batchSize ?? DEFAULT_BATCH_SIZE;
  const limits = { ...PROJECTION_LIMITS, ...opts.limits };
  const out: ProjectedRow[] = [];
  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize);
    const run = await runPureFunction(fn, { rows: batch }, limits);
    if (run.error) {
      return { ok: false, error: `batch at row ${i}: ${run.error}` };
    }
    try {
      out.push(...coerceProjectionOutput(run.result));
    } catch (err) {
      return {
        ok: false,
        error: `batch at row ${i}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return { ok: true, rows: out };
}

/**
 * Apply one projection to one pulled file, yielding a derived `DatasetPullFile`
 * with its own upsert identity. Returns `null` (with the reason logged by the
 * caller) when the projection errors, so a bad projection degrades to "raw
 * dataset only" instead of failing the whole pull.
 */
export async function applyProjectionToFile(
  source: DatasetPullFile,
  spec: ProjectionSpec,
  opts: { limits?: Partial<SandboxLimits> } = {},
): Promise<{ ok: true; file: DatasetPullFile } | { ok: false; error: string }> {
  const rows = parseCsvRows(source.csv);
  const result = await runProjection(spec.fn, rows, {
    batchSize: spec.batchSize,
    limits: opts.limits,
  });
  if (!result.ok) return result;
  return {
    ok: true,
    file: {
      fileName: spec.outputFileName,
      externalId: `${source.externalId}::${spec.id}`,
      csv: projectedRowsToCsv(result.rows),
    },
  };
}

/**
 * Expand a set of pulled files with every configured projection that targets
 * them. Derived files are appended after the raw ones; the raw pull is always
 * preserved. Errors are collected, not thrown, so one broken projection never
 * sinks the rest of the pull.
 */
export async function applyProjections(
  pulled: DatasetPullFile[],
  specs: ProjectionSpec[],
  opts: { limits?: Partial<SandboxLimits> } = {},
): Promise<{ files: DatasetPullFile[]; errors: Array<{ projectionId: string; error: string }> }> {
  const derived: DatasetPullFile[] = [];
  const errors: Array<{ projectionId: string; error: string }> = [];
  for (const spec of specs) {
    const targets =
      spec.appliesToPrefix === "*"
        ? pulled
        : pulled.filter((f) => f.externalId.startsWith(spec.appliesToPrefix));
    for (const source of targets) {
      const r = await applyProjectionToFile(source, spec, opts);
      if (r.ok) derived.push(r.file);
      else errors.push({ projectionId: spec.id, error: `${source.externalId}: ${r.error}` });
    }
  }
  return { files: [...pulled, ...derived], errors };
}

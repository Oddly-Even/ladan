/**
 * Generic PxWeb dataset provider — statistics tables from any PxWeb **API v1**
 * host (`…/PXWeb/api/v1/…`). This is the framework the framework-detector flags
 * as `pxweb`: CSN (statistik.csn.se), regions, and a long tail of agencies and
 * municipalities all run SCB's PX-Web software and speak the same API.
 *
 * It is deliberately separate from `./scb.ts`, which targets SCB's own newer
 * **v2beta** API on api.scb.se (different routes, CSV-out convenience, a
 * hardcoded kommun codelist). This provider is host-agnostic: you give it a
 * table URL, it reads that table's metadata, selects values, fetches JSON-stat2,
 * and flattens to the same long, tidy CSV shape the Kolada provider produces.
 *
 * PxWeb v1 protocol (one table):
 *   - GET  {tableUrl}                 → { title, variables: [{ code, text,
 *                                         values[], valueTexts[], time?, elimination? }] }
 *   - POST {tableUrl}  body:          → JSON-stat2 dataset
 *       { query: [{ code, selection: { filter: "item", values: [...] } }, …],
 *         response: { format: "json-stat2" } }
 *
 * A data call must stay under the host's cell ceiling (v1 installs are stricter
 * than SCB v2 — default guard 10 000). When the table has a time variable the
 * pull batches it; otherwise an over-budget table errors asking the operator to
 * narrow `selections`. One CSV per table; `externalId` is `pxweb:{tableId}` so a
 * refresh replaces in place and an unchanged table is a content-hash no-op.
 */
import { z } from "zod";
import { logger } from "@/lib/logger";
import type { DatasetProvider, DatasetPullFile } from "./types";

/** Per-call cell budget — conservative for generic v1 hosts. Env-tunable. */
const cellGuard = () => Number(process.env.PXWEB_CELL_GUARD ?? 10_000);
/** Spacing between calls — generic v1 windows are tight (often 10/10 s). */
const callSpacingMs = () => Number(process.env.PXWEB_CALL_SPACING_MS ?? 500);
const FETCH_TIMEOUT_MS = 60_000;

export const PxWebConfigSchema = z.object({
  provider: z.literal("pxweb"),
  /** Catalog entry that provisioned this source (display only). */
  catalogEntryId: z.string().optional(),
  /**
   * Full PxWeb v1 table URLs, e.g.
   * `https://statistik.csn.se/PXWeb/api/v1/sv/CSNstat/SU/E/SH/UT/SUSHUTE08.px`.
   * One CSV per table.
   */
  tableUrls: z.array(z.string().url().max(500)).min(1).max(8),
  /**
   * Optional per-variable value selection, keyed by variable code
   * (`{ Region: ["0180"], ContentsCode: ["…"] }`). A variable absent here takes
   * all of its values. Narrow this to stay under the cell ceiling.
   */
  selections: z.record(z.string(), z.array(z.string()).min(1).max(2000)).optional(),
  refreshIntervalMinutes: z
    .number()
    .int()
    .min(60)
    .max(60 * 24 * 90),
});
export type PxWebConfig = z.infer<typeof PxWebConfigSchema>;

// --- PxWeb v1 metadata + JSON-stat2 shapes (the slices we read) -------------

export type PxWebVariable = {
  code: string;
  text: string;
  values: string[];
  valueTexts: string[];
  time?: boolean;
  elimination?: boolean;
};
export type PxWebMetadata = { title?: string; variables: PxWebVariable[] };

export type JsonStat2Dataset = {
  class?: string;
  label?: string;
  /** Dimension codes in row-major order (last varies fastest). */
  id: string[];
  /** Size per dimension, aligned with `id`. */
  size: number[];
  dimension: Record<
    string,
    {
      label?: string;
      category: {
        /** code → position in this dimension. */
        index: Record<string, number>;
        /** code → human label. */
        label?: Record<string, string>;
      };
    }
  >;
  /** Cells in row-major order. null = missing. */
  value: Array<number | null>;
};

// --- Pure core: query building + JSON-stat2 flattening (unit-tested) ---------

export type PxWebQueryItem = { code: string; selection: { filter: "item"; values: string[] } };

/**
 * Resolve the selected value codes per variable: the configured `selections`
 * for that variable, else all of its values. Eliminable variables with no
 * explicit selection are still included in full (PxWeb returns every value);
 * the cell guard is what keeps the call bounded.
 */
export function resolveSelections(
  meta: PxWebMetadata,
  selections: Record<string, string[]> | undefined,
): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const v of meta.variables) {
    const chosen = selections?.[v.code];
    if (chosen && chosen.length > 0) {
      const known = new Set(v.values);
      const valid = chosen.filter((c) => known.has(c));
      if (valid.length === 0) {
        throw new Error(`PxWeb variable ${v.code}: none of the selected codes exist`);
      }
      out.set(v.code, valid);
    } else {
      out.set(v.code, v.values);
    }
  }
  return out;
}

/** Cells per period = product of selected sizes of every NON-time variable. */
export function cellsPerPeriod(meta: PxWebMetadata, selected: Map<string, string[]>): number {
  let n = 1;
  for (const v of meta.variables) {
    if (v.time) continue;
    n *= selected.get(v.code)?.length ?? 1;
  }
  return n;
}

/** Split the time variable's codes so each call stays under the cell guard. */
export function timeBatches(
  timeCodes: string[],
  perPeriod: number,
  guard = cellGuard(),
): string[][] {
  const perCall = Math.max(1, Math.floor(guard / Math.max(1, perPeriod)));
  const batches: string[][] = [];
  for (let i = 0; i < timeCodes.length; i += perCall) {
    batches.push(timeCodes.slice(i, i + perCall));
  }
  return batches;
}

/** Build the POST `query` array for one batch (the time variable is overridden). */
export function buildQuery(
  selected: Map<string, string[]>,
  timeCode: string | null,
  timeBatch: string[],
): PxWebQueryItem[] {
  const query: PxWebQueryItem[] = [];
  for (const [code, values] of selected) {
    const vals = code === timeCode ? timeBatch : values;
    query.push({ code, selection: { filter: "item", values: vals } });
  }
  return query;
}

/**
 * Flatten a JSON-stat2 dataset into long, tidy rows. For each dimension the
 * output carries the value code and its label (`{code}` + `{code}_label`), then
 * a final `value`. Row order follows the dataset's row-major `value` array.
 *
 * The decode is the standard strided index walk: for flat index f, dimension i's
 * position is `floor(f / stride_i) % size_i`, where `stride_i` is the product of
 * the sizes after i. A null cell is emitted as an empty value.
 */
export function flattenJsonStat2(ds: JsonStat2Dataset): { columns: string[]; rows: string[][] } {
  const dims = ds.id;
  const sizes = ds.size;
  const total = sizes.reduce((a, b) => a * b, 1);
  if (ds.value.length !== total) {
    throw new Error(`JSON-stat2 value length ${ds.value.length} != product(size) ${total}`);
  }

  // Per-dimension: position → code, and code → label.
  const codeByPos: Record<string, string[]> = {};
  const labelByCode: Record<string, Record<string, string>> = {};
  for (const dim of dims) {
    const cat = ds.dimension[dim]?.category;
    if (!cat) throw new Error(`JSON-stat2 missing dimension ${dim}`);
    const arr: string[] = [];
    for (const [code, pos] of Object.entries(cat.index)) arr[pos] = code;
    codeByPos[dim] = arr;
    labelByCode[dim] = cat.label ?? {};
  }

  const strides: number[] = new Array(dims.length);
  let acc = 1;
  for (let i = dims.length - 1; i >= 0; i--) {
    strides[i] = acc;
    acc *= sizes[i]!;
  }

  const columns = dims.flatMap((d) => [d, `${d}_label`]);
  columns.push("value");

  const rows: string[][] = [];
  for (let f = 0; f < total; f++) {
    const row: string[] = [];
    for (let i = 0; i < dims.length; i++) {
      const dim = dims[i]!;
      const pos = Math.floor(f / strides[i]!) % sizes[i]!;
      const code = codeByPos[dim]![pos] ?? "";
      row.push(code, labelByCode[dim]![code] ?? "");
    }
    const v = ds.value[f];
    row.push(v === null || v === undefined ? "" : String(v));
    rows.push(row);
  }
  return { columns, rows };
}

/** Minimal RFC-4180 field escaping (quote when needed, double inner quotes). */
function csvField(value: string): string {
  return /[",\n\r]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

/** Derive a stable, filesystem-safe table id from a PxWeb table URL. */
export function pxTableId(tableUrl: string): string {
  const last = tableUrl.split("/").pop() ?? tableUrl;
  const base = last.replace(/\.px$/i, "").split("?")[0] ?? last;
  const slug = base.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 60);
  return slug || "table";
}

// --- Fetch orchestration ----------------------------------------------------

let lastCallAt = 0;
async function paced(): Promise<void> {
  const wait = lastCallAt + callSpacingMs() - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCallAt = Date.now();
}

async function getMetadata(tableUrl: string): Promise<PxWebMetadata> {
  await paced();
  const res = await fetch(tableUrl, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`PxWeb metadata ${res.status} for ${tableUrl}`);
  const body = (await res.json()) as PxWebMetadata;
  if (!Array.isArray(body.variables)) {
    throw new Error(`PxWeb ${tableUrl}: metadata has no variables`);
  }
  return body;
}

async function postData(tableUrl: string, query: PxWebQueryItem[]): Promise<JsonStat2Dataset> {
  await paced();
  const res = await fetch(tableUrl, {
    method: "POST",
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ query, response: { format: "json-stat2" } }),
  });
  if (!res.ok) throw new Error(`PxWeb data ${res.status} for ${tableUrl}`);
  return (await res.json()) as JsonStat2Dataset;
}

async function pullTable(tableUrl: string, config: PxWebConfig): Promise<DatasetPullFile> {
  const meta = await getMetadata(tableUrl);
  const selected = resolveSelections(meta, config.selections);
  const perPeriod = cellsPerPeriod(meta, selected);
  if (perPeriod > cellGuard()) {
    throw new Error(
      `PxWeb ${tableUrl}: ${perPeriod} cells per period exceeds the ${cellGuard()} guard — narrow selections`,
    );
  }

  const timeVar = meta.variables.find((v) => v.time);
  const timeCode = timeVar?.code ?? null;
  const batches = timeVar
    ? timeBatches(selected.get(timeVar.code) ?? timeVar.values, perPeriod)
    : [[]];

  let columns: string[] | null = null;
  const body: string[] = [];
  for (const batch of batches) {
    const ds = await postData(tableUrl, buildQuery(selected, timeCode, batch));
    const flat = flattenJsonStat2(ds);
    columns ??= flat.columns;
    for (const row of flat.rows) body.push(row.map(csvField).join(","));
  }
  if (!columns) throw new Error(`PxWeb ${tableUrl}: no data returned`);

  // Stable byte layout so an unchanged table hashes identically across pulls.
  body.sort();
  const header = columns.map(csvField).join(",");
  const tableId = pxTableId(tableUrl);
  return {
    fileName: `pxweb-${tableId.toLowerCase()}.csv`,
    externalId: `pxweb:${tableId}`,
    csv: Buffer.from([header, ...body].join("\n") + "\n", "utf8"),
  };
}

async function pull(rawConfig: Record<string, unknown>): Promise<DatasetPullFile[]> {
  const config = PxWebConfigSchema.parse(rawConfig);
  const log = logger.child({ provider: "pxweb" });
  const files: DatasetPullFile[] = [];
  for (const tableUrl of config.tableUrls) {
    const file = await pullTable(tableUrl, config);
    log.info({ tableUrl, bytes: file.csv.length }, "pxweb table fetched");
    files.push(file);
  }
  return files;
}

export const pxwebProvider: DatasetProvider = { id: "pxweb", pull };

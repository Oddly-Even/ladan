/**
 * SCB dataset provider — national statistics from Statistics Sweden's PxWeb
 * API v2 (https://api.scb.se/OV0104/v2beta/api/v2, keyless). API limits from
 * GET /config (verified 2026-06): maxDataCells 150 000 per data call, 30
 * calls per 10 s window.
 *
 * One pull produces one CSV per configured table id. The table is the upsert
 * unit: its `externalId` is `scb:{tableId}`, so a refresh replaces each table
 * file in place and an unchanged table is a content-hash no-op upstream.
 *
 * Endpoints used:
 *   - GET /tables?lang=sv&query=…&pageSize=…   → { tables: [{ id, label, … }] }
 *   - GET /tables/{id}/metadata?lang=sv        → JSON-stat2 dataset (id/size/role/dimension)
 *   - GET /tables/{id}/data?lang=sv&outputFormat=csv&valueCodes[D]=… → CSV
 *   - GET /codelists/vs_RegionKommun07?lang=sv → all kommun codes + labels
 *
 * A data call must stay under the cell ceiling, so the pull batches the time
 * dimension: cells-per-period = product of the selected sizes of every
 * non-time dimension, periods-per-call = floor(guard / cells-per-period).
 * Optional `municipalityCodes` narrow the geo dimension (`role.geo`, falling
 * back to "Region") on tables that have one; other dimensions take all
 * values.
 */
import { z } from "zod";
import { logger } from "@/lib/logger";
import { datasetFileName } from "./naming";
import type { DatasetProvider, DatasetPullFile } from "./types";

const SCB_BASE = "https://api.scb.se/OV0104/v2beta/api/v2";
/** Per-call cell budget — headroom under the API's maxDataCells (150 000). */
const CELL_GUARD = 100_000;
/**
 * Spacing between calls — stays inside the 30-calls-per-10 s window. Env
 * override exists for the test suite (stubbed fetch, pacing is dead time).
 */
const CALL_SPACING_MS = Number(process.env.SCB_CALL_SPACING_MS ?? 400);
const FETCH_TIMEOUT_MS = 60_000;
/** Canonical kommun valueset — the municipality picker's option list. */
const KOMMUN_CODELIST = "vs_RegionKommun07";

export const ScbConfigSchema = z.object({
  provider: z.literal("scb"),
  /** Catalog entry that provisioned this source (display only). */
  catalogEntryId: z.string().optional(),
  /** PxWeb table ids (e.g. "TAB1267"). One CSV per table. */
  tableIds: z.array(z.string().min(1).max(40)).min(1).max(8),
  /**
   * Optional 4-digit kommun codes filtering the geo dimension on tables that
   * have one. Omitted ⇒ all values of every non-time dimension.
   */
  municipalityCodes: z
    .array(z.string().regex(/^\d{4}$/))
    .min(1)
    .max(60)
    .optional(),
  refreshIntervalMinutes: z
    .number()
    .int()
    .min(60)
    .max(60 * 24 * 90),
});
export type ScbConfig = z.infer<typeof ScbConfigSchema>;

/** JSON-stat2 slice of /tables/{id}/metadata the pull needs. */
type ScbMetadata = {
  /** Human-readable table title (dataset-level `label` in JSON-stat2). */
  label?: string;
  id: string[];
  size: number[];
  role?: { time?: string[]; geo?: string[] };
  dimension: Record<string, { category: { index: Record<string, number> } }>;
};

let lastCallAt = 0;
/** Sequential pacing for every SCB call (module-level: pulls run one at a time). */
async function paced(): Promise<void> {
  const wait = lastCallAt + CALL_SPACING_MS - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastCallAt = Date.now();
}

async function fetchScb(path: string, params: URLSearchParams): Promise<Response> {
  await paced();
  const url = `${SCB_BASE}${path}?${params}`;
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { accept: "*/*" },
  });
  if (!res.ok) {
    throw new Error(`SCB API ${res.status} for ${url}`);
  }
  return res;
}

export async function searchScbTables(
  query: string,
): Promise<{ id: string; label: string; firstPeriod: string; lastPeriod: string }[]> {
  const res = await fetchScb("/tables", new URLSearchParams({ lang: "sv", query, pageSize: "50" }));
  const body = (await res.json()) as {
    tables?: { id: string; label: string; firstPeriod?: string; lastPeriod?: string }[];
  };
  return (body.tables ?? []).map((t) => ({
    id: t.id,
    label: t.label,
    firstPeriod: t.firstPeriod ?? "",
    lastPeriod: t.lastPeriod ?? "",
  }));
}

/** Kommuner as SCB knows them, so the picker's codes always match the data API. */
export async function listScbMunicipalities(): Promise<{ id: string; title: string }[]> {
  const res = await fetchScb(`/codelists/${KOMMUN_CODELIST}`, new URLSearchParams({ lang: "sv" }));
  const body = (await res.json()) as { values?: { code: string; label: string }[] };
  return (body.values ?? [])
    .filter((v) => /^\d{4}$/.test(v.code))
    .map((v) => ({ id: v.code, title: v.label }));
}

/** Chunk the time codes so each data call stays under the cell budget. */
function timeBatches(timeCodes: string[], cellsPerPeriod: number): string[][] {
  const perCall = Math.max(1, Math.floor(CELL_GUARD / cellsPerPeriod));
  const batches: string[][] = [];
  for (let i = 0; i < timeCodes.length; i += perCall) {
    batches.push(timeCodes.slice(i, i + perCall));
  }
  return batches;
}

/** Strip BOM, normalize CRLF→LF, drop trailing empty lines. */
function csvLines(raw: string): string[] {
  return raw
    .replace(/^\uFEFF/, "")
    .replaceAll("\r\n", "\n")
    .split("\n")
    .filter((line) => line.length > 0);
}

async function pullTable(tableId: string, config: ScbConfig): Promise<DatasetPullFile> {
  const metaRes = await fetchScb(
    `/tables/${encodeURIComponent(tableId)}/metadata`,
    new URLSearchParams({ lang: "sv" }),
  );
  const meta = (await metaRes.json()) as ScbMetadata;

  const timeDim = meta.role?.time?.[0] ?? "Tid";
  const geoDim = meta.role?.geo?.[0] ?? "Region";
  const timeCodes = Object.keys(meta.dimension[timeDim]?.category.index ?? {}).sort();
  if (timeCodes.length === 0) {
    throw new Error(`SCB table ${tableId}: no time dimension (${timeDim}) in metadata`);
  }

  // Selected size per non-time dimension: the geo filter when configured and
  // present on the table, the full dimension otherwise.
  const valueCodes = new Map<string, string[]>();
  let cellsPerPeriod = 1;
  for (const [i, dim] of meta.id.entries()) {
    if (dim === timeDim) continue;
    if (dim === geoDim && config.municipalityCodes) {
      const known = meta.dimension[dim]?.category.index ?? {};
      const selected = config.municipalityCodes.filter((code) => code in known);
      if (selected.length === 0) {
        throw new Error(
          `SCB table ${tableId}: none of the configured municipality codes exist in its ${dim} dimension`,
        );
      }
      valueCodes.set(dim, selected);
      cellsPerPeriod *= selected.length;
    } else {
      cellsPerPeriod *= meta.size[i] ?? 1;
    }
  }
  if (cellsPerPeriod > CELL_GUARD) {
    throw new Error(
      `SCB table ${tableId}: ${cellsPerPeriod} cells per period exceeds the API limit — restrict municipalityCodes or choose a narrower table`,
    );
  }

  const lines: string[] = [];
  for (const batch of timeBatches(timeCodes, cellsPerPeriod)) {
    const params = new URLSearchParams({ lang: "sv", outputFormat: "csv" });
    for (const [dim, codes] of valueCodes) {
      params.set(`valueCodes[${dim}]`, codes.join(","));
    }
    params.set(`valueCodes[${timeDim}]`, batch.join(","));
    const res = await fetchScb(`/tables/${encodeURIComponent(tableId)}/data`, params);
    const [chunkHeader, ...chunkBody] = csvLines(await res.text());
    if (chunkHeader === undefined) continue;
    if (lines.length === 0) lines.push(chunkHeader);
    lines.push(...chunkBody);
  }
  if (lines.length === 0) {
    throw new Error(`SCB table ${tableId}: data response was empty`);
  }

  // Sort for a stable byte layout so an unchanged dataset hashes identically
  // across pulls (the upsert no-op).
  const [header, ...body] = lines;
  body.sort();
  return {
    fileName: datasetFileName("scb", tableId, meta.label),
    externalId: `scb:${tableId}`,
    csv: Buffer.from([header, ...body].join("\n") + "\n", "utf8"),
  };
}

async function pull(rawConfig: Record<string, unknown>): Promise<DatasetPullFile[]> {
  const config = ScbConfigSchema.parse(rawConfig);
  const log = logger.child({ provider: "scb" });

  const files: DatasetPullFile[] = [];
  for (const tableId of config.tableIds) {
    const file = await pullTable(tableId, config);
    log.info({ tableId, bytes: file.csv.length }, "scb table fetched");
    files.push(file);
  }
  return files;
}

export const scbProvider: DatasetProvider = { id: "scb", pull };

/**
 * Socialstyrelsen dataset provider — health and welfare statistics from the
 * statistical database API (https://sdb.socialstyrelsen.se/api/v1, keyless,
 * verified 2026-06).
 *
 * One pull produces ONE CSV for the configured subject (ämne); the subject is
 * the upsert unit: `externalId` is `socialstyrelsen:{subject}`, so a refresh
 * (or a filter change) replaces the file in place and an unchanged result is
 * a content-hash no-op upstream.
 *
 * Endpoints used:
 *   - GET /sv                    → subjects [{ namn, text }]
 *   - GET /sv/{amne}             → dimensions [{ namn, text }]
 *   - GET /sv/{amne}/{dim}       → values [{ id, kod?, text }]
 *   - GET /sv/{amne}/resultat[/{dim}/{ids,…}]?per_sida=…&sida=… →
 *       { data: [{ {dim}Id…, ar, varde }], nasta_sida, sidor }
 *
 * Result rows carry numeric value ids per dimension (`regionId`, `mattId`, …)
 * plus `ar` and `varde` (a string with Swedish decimal comma; suppressed
 * values are non-numeric). The CSV resolves each id to its text and
 * normalizes `varde` to dot-decimal so the files are directly SQL-queryable.
 */
import { z } from "zod";
import { logger } from "@/lib/logger";
import { datasetFileName } from "./naming";
import type { DatasetProvider, DatasetPullFile } from "./types";

const SDB_BASE = "https://sdb.socialstyrelsen.se/api/v1";
const PAGE_SIZE = 5000;
/** Hard page cap per pull (~1M rows) — past it the operator must narrow filters. */
export const MAX_PAGES = 200;
const FETCH_TIMEOUT_MS = 60_000;

export const SocialstyrelsenConfigSchema = z.object({
  provider: z.literal("socialstyrelsen"),
  /** Catalog entry that provisioned this source (display only). */
  catalogEntryId: z.string().optional(),
  /** Subject id (`namn` from the subjects list), e.g. "amning". One per source. */
  subject: z
    .string()
    .min(1)
    .max(100)
    .regex(/^[a-z0-9_]+$/),
  /**
   * Dimension filters: dimension name → value ids (from that dimension's
   * value list). A missing dimension takes all values.
   */
  filters: z.record(z.string(), z.array(z.number().int()).min(1).max(500)).optional(),
  refreshIntervalMinutes: z
    .number()
    .int()
    .min(60)
    .max(60 * 24 * 90),
});
export type SocialstyrelsenConfig = z.infer<typeof SocialstyrelsenConfigSchema>;

type SdbDimension = { namn: string; text: string };
type SdbValue = { id: number; kod?: string; text: string };
type SdbResultPage = {
  data?: Record<string, unknown>[];
  nasta_sida?: string | null;
};

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Socialstyrelsen API ${res.status} for ${url}`);
  }
  return res.json();
}

export async function listSdbSubjects(): Promise<{ id: string; title: string }[]> {
  const subjects = (await fetchJson(`${SDB_BASE}/sv`)) as { namn: string; text: string }[];
  return subjects.map((s) => ({ id: s.namn, title: s.text }));
}

/** Dimensions + their value lists for one subject — the filter picker's options. */
export async function listSdbSubjectDimensions(
  subject: string,
): Promise<{ id: string; title: string; values: { id: number; title: string }[] }[]> {
  const safe = encodeURIComponent(subject);
  const dims = (await fetchJson(`${SDB_BASE}/sv/${safe}`)) as SdbDimension[];
  return Promise.all(
    dims.map(async (dim) => {
      const values = (await fetchJson(
        `${SDB_BASE}/sv/${safe}/${encodeURIComponent(dim.namn)}`,
      )) as SdbValue[];
      return {
        id: dim.namn,
        title: dim.text,
        values: values.map((v) => ({ id: v.id, title: v.text })),
      };
    }),
  );
}

/** Minimal CSV field escaping (RFC 4180): quote when needed, double quotes. */
function csvField(value: string | number | null): string {
  if (value === null) return "";
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

/** "5,6" → "5.6"; non-numeric (suppressed markers like "X", "..") → blank. */
function normalizeVarde(raw: unknown): string {
  const s = String(raw ?? "")
    .replace(/[\s\u00a0\u202f]+/g, "")
    .replace(",", ".");
  return /^-?\d+(\.\d+)?$/.test(s) ? s : "";
}

async function pull(rawConfig: Record<string, unknown>): Promise<DatasetPullFile[]> {
  const config = SocialstyrelsenConfigSchema.parse(rawConfig);
  const log = logger.child({ provider: "socialstyrelsen" });
  const safe = encodeURIComponent(config.subject);

  const dims = (await fetchJson(`${SDB_BASE}/sv/${safe}`)) as SdbDimension[];
  const valueTitles = new Map<string, Map<number, string>>();
  for (const dim of dims) {
    const values = (await fetchJson(
      `${SDB_BASE}/sv/${safe}/${encodeURIComponent(dim.namn)}`,
    )) as SdbValue[];
    valueTitles.set(dim.namn, new Map(values.map((v) => [v.id, v.text])));
  }

  // Filter segments in the API's dimension order: /resultat/region/1,2/matt/2
  const segments: string[] = [];
  for (const dim of dims) {
    const ids = config.filters?.[dim.namn];
    if (ids && ids.length > 0) {
      segments.push(`${encodeURIComponent(dim.namn)}/${ids.join(",")}`);
    }
  }
  const resultBase = [`${SDB_BASE}/sv/${safe}/resultat`, ...segments].join("/");

  // `ar` rides in rows as a plain year, not an id column; every other
  // dimension contributes an id + resolved-text column pair.
  const idDims = dims.filter((d) => d.namn !== "ar").map((d) => d.namn);
  const header = [...idDims.flatMap((d) => [`${d}_id`, d]), "ar", "varde"].join(",");

  const body: string[] = [];
  let url: string | null = `${resultBase}?per_sida=${PAGE_SIZE}`;
  let pages = 0;
  while (url) {
    pages++;
    if (pages > MAX_PAGES) {
      throw new Error(
        `Socialstyrelsen subject ${config.subject}: result exceeds ${MAX_PAGES * PAGE_SIZE} rows — narrow the filters`,
      );
    }
    const page = (await fetchJson(url)) as SdbResultPage;
    for (const row of page.data ?? []) {
      const cells: string[] = [];
      for (const dim of idDims) {
        const id = row[`${dim}Id`];
        const numeric = typeof id === "number" ? id : Number(id);
        cells.push(csvField(Number.isFinite(numeric) ? numeric : ""));
        cells.push(csvField(valueTitles.get(dim)?.get(numeric) ?? ""));
      }
      cells.push(csvField(typeof row.ar === "number" ? row.ar : String(row.ar ?? "")));
      cells.push(csvField(normalizeVarde(row.varde)));
      body.push(cells.join(","));
    }
    // The API echoes http:// links; stay on https and our own base.
    const next = page.nasta_sida;
    url = next ? next.replace(/^http:\/\//, "https://") : null;
  }

  // Sort for a stable byte layout so an unchanged dataset hashes identically
  // across pulls (the upsert no-op).
  body.sort();
  log.info(
    { subject: config.subject, rows: body.length, pages },
    "socialstyrelsen subject fetched",
  );
  return [
    {
      fileName: datasetFileName("socialstyrelsen", config.subject),
      externalId: `socialstyrelsen:${config.subject}`,
      csv: Buffer.from([header, ...body].join("\n") + "\n", "utf8"),
    },
  ];
}

export const socialstyrelsenProvider: DatasetProvider = { id: "socialstyrelsen", pull };

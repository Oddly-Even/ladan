/**
 * Kolada dataset provider — municipal and regional KPIs from RKA's open API
 * (https://api.kolada.se/v3, keyless). API v2 returns 410 Gone; v3 is the
 * live version (verified 2026-06).
 *
 * One pull produces one CSV per requested KPI group, rows =
 * (municipality × KPI × year × gender). The group is the upsert unit: its
 * `externalId` is `kolada:{groupId}`, so a refresh replaces each group file
 * in place and an unchanged group is a content-hash no-op upstream.
 *
 * Endpoints used (all paginated via `next_url`):
 *   - GET /v3/kpi_groups                       → { values: [{ id, title, members: [{ member_id, member_title }] }] }
 *   - GET /v3/municipality                     → { values: [{ id, title, type }] }
 *   - GET /v3/data/kpi/{ids}/municipality/{m}  → { values: [{ kpi, period, municipality, values: [{ gender, value, … }] }] }
 */
import { z } from "zod";
import { logger } from "@/lib/logger";
import { datasetFileName } from "./naming";
import type { DatasetProvider, DatasetPullFile } from "./types";

const KOLADA_BASE = "https://api.kolada.se/v3";
/** KPI ids per data request — keeps URLs well under length limits. */
const KPI_BATCH = 20;
const FETCH_TIMEOUT_MS = 30_000;

export const KoladaConfigSchema = z.object({
  provider: z.literal("kolada"),
  /** Catalog entry that provisioned this source (display only). */
  catalogEntryId: z.string().optional(),
  /** 4-digit municipality codes (e.g. "1440" = Ale). */
  municipalityCodes: z
    .array(z.string().regex(/^\d{4}$/))
    .min(1)
    .max(60),
  /** Kolada KPI-group ids (e.g. "G2KPI112"). */
  kpiGroupIds: z.array(z.string().min(1)).min(1).max(20),
  refreshIntervalMinutes: z
    .number()
    .int()
    .min(60)
    .max(60 * 24 * 90),
});
export type KoladaConfig = z.infer<typeof KoladaConfigSchema>;

type KpiGroup = {
  id: string;
  title: string;
  members: { member_id: string; member_title: string }[];
};
type DataValue = {
  kpi: string;
  period: number;
  municipality: string;
  values: { gender: string; value: number | null; isdeleted?: boolean }[];
};

async function fetchJson(url: string): Promise<unknown> {
  const res = await fetch(url, {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    headers: { accept: "application/json" },
  });
  if (!res.ok) {
    throw new Error(`Kolada API ${res.status} for ${url}`);
  }
  return res.json();
}

/** Follow `next_url` pagination, concatenating every page's `values`. */
async function fetchAllPages<T>(firstUrl: string): Promise<T[]> {
  const out: T[] = [];
  let url: string | null = firstUrl;
  while (url) {
    const page = (await fetchJson(url)) as { values?: T[]; next_url?: string | null };
    out.push(...(page.values ?? []));
    url = page.next_url ?? null;
  }
  return out;
}

/** Minimal CSV field escaping (RFC 4180): quote when needed, double quotes. */
function csvField(value: string | number | null): string {
  if (value === null) return "";
  const s = String(value);
  return /[",\n\r]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
}

export async function listKoladaKpiGroups(): Promise<{ id: string; title: string }[]> {
  const groups = await fetchAllPages<KpiGroup>(`${KOLADA_BASE}/kpi_groups?per_page=5000`);
  return groups.map((g) => ({ id: g.id, title: g.title }));
}

/**
 * Municipalities as Kolada knows them — the picker's option list, so the
 * 4-digit codes always match what the data endpoint accepts. `type` "K" =
 * kommun, "L" = region; the operator picker offers kommuner only.
 */
export async function listKoladaMunicipalities(): Promise<{ id: string; title: string }[]> {
  const all = await fetchAllPages<{ id: string; title: string; type: string }>(
    `${KOLADA_BASE}/municipality?per_page=2000`,
  );
  return all.filter((m) => m.type === "K").map((m) => ({ id: m.id, title: m.title }));
}

async function pull(rawConfig: Record<string, unknown>): Promise<DatasetPullFile[]> {
  const config = KoladaConfigSchema.parse(rawConfig);
  const log = logger.child({ provider: "kolada" });

  const [allGroups, municipalities] = await Promise.all([
    fetchAllPages<KpiGroup>(`${KOLADA_BASE}/kpi_groups?per_page=5000`),
    fetchAllPages<{ id: string; title: string }>(`${KOLADA_BASE}/municipality?per_page=2000`),
  ]);
  const muniTitle = new Map(municipalities.map((m) => [m.id, m.title]));
  const groupsById = new Map(allGroups.map((g) => [g.id, g]));

  const files: DatasetPullFile[] = [];
  for (const groupId of config.kpiGroupIds) {
    const group = groupsById.get(groupId);
    if (!group) {
      throw new Error(`Kolada KPI group ${groupId} not found`);
    }
    const kpiTitle = new Map(group.members.map((m) => [m.member_id, m.member_title]));
    const kpiIds = group.members.map((m) => m.member_id);
    const muniSegment = config.municipalityCodes.join(",");

    const lines = ["municipality_code,municipality,kpi_id,kpi_title,year,gender,value"];
    for (let i = 0; i < kpiIds.length; i += KPI_BATCH) {
      const batch = kpiIds.slice(i, i + KPI_BATCH).join(",");
      const rows = await fetchAllPages<DataValue>(
        `${KOLADA_BASE}/data/kpi/${batch}/municipality/${muniSegment}`,
      );
      for (const row of rows) {
        for (const v of row.values) {
          if (v.isdeleted || v.value === null) continue;
          lines.push(
            [
              csvField(row.municipality),
              csvField(muniTitle.get(row.municipality) ?? ""),
              csvField(row.kpi),
              csvField(kpiTitle.get(row.kpi) ?? ""),
              csvField(row.period),
              csvField(v.gender),
              csvField(v.value),
            ].join(","),
          );
        }
      }
    }
    // Rows arrive grouped per API page; sort for a stable byte layout so an
    // unchanged dataset hashes identically across pulls (the upsert no-op).
    const [header, ...body] = lines;
    body.sort();
    log.info({ groupId, rows: body.length }, "kolada group fetched");
    files.push({
      fileName: datasetFileName("kolada", groupId, group.title),
      externalId: `kolada:${groupId}`,
      csv: Buffer.from([header, ...body].join("\n") + "\n", "utf8"),
    });
  }
  return files;
}

export const koladaProvider: DatasetProvider = { id: "kolada", pull };

/**
 * Client-safe types + pure helpers for the unified source catalog. Kept apart
 * from `source-catalog.ts` (which imports the DB client) so client components —
 * the catalog panel, rows, and add-source dialog — can import the shapes and
 * the file→entry mapping without pulling server-only code into the bundle.
 */
import type { UploadedFilePublic } from "@/lib/files/uploaded-files";
import type { AuthorityTier } from "@/lib/authority/tiers";
import type { SensitivityLevel } from "@/lib/confidentiality/levels";

export type SourceKind = "web" | "file" | "curated" | "dataset" | "push";

/**
 * Cross-kind status — the single vocabulary behind the status strip, chip tone,
 * and per-row pill. See the doc comment on the strip for what each means.
 */
export type SourceStatus = "indexed" | "running" | "overdue" | "queued" | "draft" | "failed";

export type SourceMetric =
  | { kind: "pages"; value: number } // SIDOR
  | { kind: "documents"; value: number } // DOKUMENT
  | { kind: "rows"; value: number } // RADER
  | { kind: "queryable" }; // DuckDB · FRÅGBAR

export type SourceDescriptor =
  | {
      kind: "web";
      /** URL pathname (`/dokumentlista`), shown before the cadence. */
      path: string;
      pathPrefix: string | null;
      crawlType: string;
      refreshIntervalMinutes: number | null;
    }
  | {
      kind: "file";
      mime: string;
      sizeBytes: number;
      tabular: boolean;
      /** Per-file security labels — files carry their own, unlike other kinds (source-level). */
      authorityTier: AuthorityTier;
      sensitivity: SensitivityLevel;
    }
  | { kind: "curated"; docCount: number }
  | { kind: "dataset"; provider: string | null; refreshIntervalMinutes: number | null }
  | { kind: "push"; endpointPath: string };

export type SourceEntry = {
  id: string;
  kind: SourceKind;
  title: string;
  status: SourceStatus;
  /** ISO string; null when never processed. */
  updatedAt: string | null;
  detailHref: string | null;
  descriptor: SourceDescriptor;
  metric: SourceMetric | null;
  /** Web only: whether the source's vectors are present in this collection. */
  embeddingsOk: boolean | null;
};

export type SourceCatalog = {
  /** Web + curated + dataset + push in full; files as a capped, attention-first preview. */
  entries: SourceEntry[];
  groups: { kind: SourceKind; count: number }[];
  typeCounts: Record<SourceKind | "all", number>;
  statusSummary: { status: SourceStatus; count: number }[];
  totals: { sources: number; documents: number };
  /** True file count in the collection (may exceed the preview entries). */
  fileTotal: number;
};

/** Display order for groups and the chip row. */
export const SOURCE_KIND_ORDER: SourceKind[] = ["web", "file", "curated", "dataset", "push"];

/** Display order for the aggregate status strip (non-zero only). */
export const STATUS_ORDER: SourceStatus[] = [
  "indexed",
  "running",
  "overdue",
  "queued",
  "draft",
  "failed",
];

/** Files rendered inline per group in the overview before "Visa alla N →". */
export const PREVIEW_CAP = 8;

const ATTENTION_RANK: Record<SourceStatus, number> = {
  failed: 0,
  overdue: 1,
  queued: 2,
  running: 3,
  draft: 4,
  indexed: 5,
};

/**
 * Needs-attention-first ordering: surface the rows an operator must act on
 * (failed → overdue → queued) ahead of healthy ones, then most-recently-touched.
 */
export function compareByAttention(a: SourceEntry, b: SourceEntry): number {
  const r = ATTENTION_RANK[a.status] - ATTENTION_RANK[b.status];
  if (r !== 0) return r;
  const at = a.updatedAt ? Date.parse(a.updatedAt) : 0;
  const bt = b.updatedAt ? Date.parse(b.updatedAt) : 0;
  return bt - at;
}

export function fileStatus(status: UploadedFilePublic["status"]): SourceStatus {
  switch (status) {
    case "queued":
      return "queued";
    case "processing":
      return "running";
    case "failed":
      return "failed";
    default:
      return "indexed";
  }
}

const EXT_BY_MIME: Record<string, string> = {
  "application/pdf": "PDF",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "DOCX",
  "text/markdown": "Markdown",
  "text/plain": "TXT",
  "text/csv": "CSV",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "XLSX",
};

/** Short format label for a file's mime (falls back to the raw subtype). */
export function fileFormatLabel(mime: string): string {
  return EXT_BY_MIME[mime] ?? mime.split("/").pop()?.toUpperCase() ?? mime;
}

/** Build the `SourceEntry` for one uploaded file — shared by server + client. */
export function fileToEntry(file: UploadedFilePublic): SourceEntry {
  const tabular = file.tabularMetadata != null;
  const rows = tabular
    ? (file.tabularMetadata?.sheets ?? []).reduce((sum, s) => sum + (s.rowCount ?? 0), 0)
    : 0;
  return {
    id: file.id,
    kind: "file",
    title: file.name,
    status: fileStatus(file.status),
    updatedAt: (file.processedAt ?? file.createdAt)?.toISOString() ?? null,
    detailHref: null,
    descriptor: {
      kind: "file",
      mime: file.mimeType,
      sizeBytes: file.sizeBytes,
      tabular,
      authorityTier: file.authorityTier,
      sensitivity: file.sensitivity,
    },
    metric: tabular
      ? rows > 0
        ? { kind: "rows", value: rows }
        : { kind: "queryable" }
      : file.pageCount != null
        ? { kind: "pages", value: file.pageCount }
        : null,
    embeddingsOk: null,
  };
}

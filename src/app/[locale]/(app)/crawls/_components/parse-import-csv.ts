/**
 * Client-side parsing for the bulk source import. Turns a CSV (or a plain
 * newline-separated URL list) into the canonical rows the import action takes.
 * The server (`ImportCrawlSourcesSchema` + `importCrawlSourcesCommand`) is the
 * authoritative validator; this only shapes the preview and drops obviously
 * unusable rows so the operator sees what will be sent.
 *
 * The import is URL-only by design (crawl type / cadence are set per source
 * after import), so only `url` and an optional `name` are read. A real export
 * (e.g. `prod_urls.csv`) carries extra columns (base_host, id, last_crawled_at,
 * status, consecutive_failures) that are simply ignored.
 */
import Papa from "papaparse";

export type ParsedImportRow = {
  url: string;
  name?: string;
  /** False when the row can't be imported (no usable URL); `issue` says why. */
  valid: boolean;
  issue?: string;
};

/** The wire shape sent to the import action (valid rows only, preview fields dropped). */
export type ImportRowPayload = Omit<ParsedImportRow, "valid" | "issue">;

function pick(row: Record<string, string>, ...names: string[]): string | undefined {
  for (const [key, value] of Object.entries(row)) {
    if (names.includes(key.trim().toLowerCase()) && value?.trim()) return value.trim();
  }
  return undefined;
}

/** Decode the few HTML entities that show up in exported URLs (notably `&amp;`). */
function decodeEntities(value: string): string {
  return value.replace(/&amp;/g, "&");
}

/** Normalize a bare host into an absolute https URL; leave a full URL as-is. */
function normalizeUrl(raw: string): string {
  const trimmed = decodeEntities(raw.trim());
  if (!trimmed) return trimmed;
  return /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
}

function isParseableUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    return (
      (parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname.includes(".")
    );
  } catch {
    return false;
  }
}

function toRow(rawUrl: string, fields: Record<string, string>): ParsedImportRow {
  const url = normalizeUrl(rawUrl);
  const name = pick(fields, "name", "title");
  if (!url) return { url, name, valid: false, issue: "missing-url" };
  if (!isParseableUrl(url)) return { url, name, valid: false, issue: "invalid-url" };
  return { url, name, valid: true };
}

/**
 * Parse a CSV string. When a `url` column is present, rows are keyed by header;
 * otherwise the first column of each row is treated as the URL (a header-less
 * URL dump still works).
 */
export function parseImportCsv(text: string): ParsedImportRow[] {
  const result = Papa.parse<Record<string, string>>(text, {
    header: true,
    skipEmptyLines: "greedy",
    transformHeader: (h) => h.trim(),
  });

  const headers = result.meta.fields ?? [];
  const hasUrlColumn = headers.some((h) => h.trim().toLowerCase() === "url");

  if (hasUrlColumn) {
    return result.data
      .map((row) => toRow(pick(row, "url") ?? "", row))
      .filter((row) => row.url.length > 0);
  }

  // No `url` header — re-parse header-less and take the first cell as the URL.
  const flat = Papa.parse<string[]>(text, { skipEmptyLines: "greedy" });
  return flat.data
    .map((cols) => (cols[0] ?? "").trim())
    .filter((cell) => cell.length > 0)
    .map((cell) => toRow(cell, {}));
}

/** Parse a plain newline-separated list of URLs (the zero-dependency fallback). */
export function parseUrlLines(text: string): ParsedImportRow[] {
  return text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .map((line) => toRow(line, {}));
}

export function toPayload(rows: ParsedImportRow[]): ImportRowPayload[] {
  return rows.filter((row) => row.valid).map(({ valid: _valid, issue: _issue, ...rest }) => rest);
}

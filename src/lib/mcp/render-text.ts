/**
 * Generic human-readable rendering of structured tool results.
 *
 * MCP tool results carry two channels: `structuredContent` (machine-readable,
 * lossless) and the `content` text block (what chat UIs show verbatim and what
 * the model reads first). Dumping `JSON.stringify(rows)` into the text block
 * makes every management op read like a database leak — UUID columns, ISO
 * timestamps, `null`s. This module renders the SAME data as compact markdown:
 * arrays of records become tables (informative columns first, id-ish last),
 * single records become `key: value` lines, scalars print as-is. The full
 * payload always stays available in `structuredContent`.
 */

const PREFERRED_KEYS = [
  "name",
  "slug",
  "title",
  "label",
  "status",
  "state",
  "kind",
  "type",
  "count",
  "url",
] as const;

const DEFAULT_MAX_ROWS = 50;
const DEFAULT_MAX_COLUMNS = 8;

export type RenderTextOptions = {
  maxRows?: number;
  maxColumns?: number;
};

const ISO_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

export function isIsoTimestamp(value: string): boolean {
  return ISO_TIMESTAMP.test(value);
}

/** "2026-06-12T08:16:47.696Z" → "2026-06-12 08:16" (UTC; seconds add noise, not signal). */
export function humanizeTimestamp(iso: string): string {
  return `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

type PagedEnvelope = { items: unknown[]; total: number; limit: number; offset: number };

/**
 * The `{ items, total, limit, offset }` shape every paged list op returns (see
 * `paged()` in management/output-schemas.ts). The exact key set is required, not a
 * superset: a future result that carries extra envelope metadata (facets, status)
 * must fall through to the generic record renderer rather than have it silently
 * dropped here.
 */
function isPagedEnvelope(value: unknown): value is PagedEnvelope {
  if (!isPlainObject(value)) return false;
  const keys = Object.keys(value);
  if (keys.length !== 4) return false;
  return (
    Array.isArray(value.items) &&
    typeof value.total === "number" &&
    typeof value.limit === "number" &&
    typeof value.offset === "number"
  );
}

function isIdKey(key: string): boolean {
  return key === "id" || key.endsWith("Id") || key.endsWith("_id");
}

/** Cell rendering: scalars verbatim (timestamps humanized), composites as counts. */
function formatValue(value: unknown): string {
  if (value === null || value === undefined) return "—";
  if (typeof value === "string") return isIsoTimestamp(value) ? humanizeTimestamp(value) : value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Array.isArray(value)) {
    if (value.length === 0) return "—";
    if (value.every((v) => typeof v === "string" || typeof v === "number")) {
      const joined = value.join(", ");
      return joined.length <= 60 ? joined : `${value.length} items`;
    }
    return `${value.length} item${value.length === 1 ? "" : "s"}`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value);
    return keys.length === 0 ? "—" : `{${keys.length} fields}`;
  }
  return String(value);
}

function escapeCell(text: string): string {
  return text.replaceAll("|", "\\|").replaceAll("\n", " ");
}

/**
 * Column order for a record list: preferred informative keys first (in the
 * preferred order), then the remaining keys in first-seen order, id-ish keys
 * last (the model still needs ids for follow-up calls — they're just not the
 * headline). Capped at `maxColumns`, preferring to drop tail columns.
 */
function orderColumns(rows: Record<string, unknown>[], maxColumns: number): string[] {
  const seen: string[] = [];
  const present = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!present.has(key)) {
        present.add(key);
        seen.push(key);
      }
    }
  }
  const preferred = PREFERRED_KEYS.filter((k) => present.has(k));
  const ids = seen.filter((k) => isIdKey(k) && !PREFERRED_KEYS.includes(k as never));
  const rest = seen.filter(
    (k) => !preferred.includes(k as (typeof PREFERRED_KEYS)[number]) && !ids.includes(k),
  );
  const ordered = [...preferred, ...rest, ...ids];
  if (ordered.length <= maxColumns) return ordered;
  // Keep at least one id column reachable when truncating, so follow-up ops
  // (delete X, update X) still have their handle in the text view.
  const kept = ordered.slice(0, maxColumns);
  if (ids.length > 0 && !kept.some((k) => isIdKey(k))) kept[maxColumns - 1] = ids[0]!;
  return kept;
}

function renderTable(rows: Record<string, unknown>[], opts: Required<RenderTextOptions>): string {
  const columns = orderColumns(rows, opts.maxColumns);
  const shown = rows.slice(0, opts.maxRows);
  const lines = [
    `| ${columns.join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    ...shown.map((row) => `| ${columns.map((c) => escapeCell(formatValue(row[c]))).join(" | ")} |`),
  ];
  const dropped = rows.length - shown.length;
  if (dropped > 0) {
    lines.push("", `… and ${dropped} more (full data in the structured result).`);
  }
  return lines.join("\n");
}

function renderRecord(record: Record<string, unknown>): string {
  const keys = Object.keys(record);
  if (keys.length === 0) return "{}";
  return keys.map((key) => `${key}: ${formatValue(record[key])}`).join("\n");
}

/**
 * Render a paged envelope: its `items` through the normal array path (table for
 * records, list for scalars), plus a footer naming the page within `total`. Without
 * this, the envelope hits `renderRecord` and the nested `items` array collapses to a
 * bare "N items" count — the actual rows never reach the text channel.
 */
function renderPaged(envelope: PagedEnvelope, opts: Required<RenderTextOptions>): string {
  const { items, total, offset } = envelope;
  if (items.length === 0) {
    return total > 0 || offset > 0
      ? `No results.\n\nShowing 0 of ${total} (offset ${offset}).`
      : "No results.";
  }
  const body = renderResultText(items, opts);
  if (offset === 0 && items.length === total) return body;
  const range = `${offset + 1}–${offset + items.length}`;
  return `${body}\n\nShowing ${range} of ${total}. Use limit/offset to page; full data in the structured result.`;
}

/**
 * Render any tool result as readable markdown. Never throws — anything the
 * heuristics can't shape falls back to compact JSON.
 */
export function renderResultText(result: unknown, opts: RenderTextOptions = {}): string {
  const resolved = {
    maxRows: opts.maxRows ?? DEFAULT_MAX_ROWS,
    maxColumns: opts.maxColumns ?? DEFAULT_MAX_COLUMNS,
  };
  if (result === null || result === undefined) return "Done.";
  if (typeof result === "string" || typeof result === "number" || typeof result === "boolean") {
    return String(result);
  }
  if (isPagedEnvelope(result)) return renderPaged(result, resolved);
  if (Array.isArray(result)) {
    if (result.length === 0) return "No results.";
    if (result.every(isPlainObject)) {
      return `${result.length} result${result.length === 1 ? "" : "s"}:\n\n${renderTable(result, resolved)}`;
    }
    return result.map((v) => `- ${formatValue(v)}`).join("\n");
  }
  if (isPlainObject(result)) return renderRecord(result);
  try {
    return JSON.stringify(result);
  } catch {
    return String(result);
  }
}

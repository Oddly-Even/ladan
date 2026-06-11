/**
 * The personal-data kinds the ingest scan detects. Dependency-free on purpose:
 * the schema, the scanner, and the UI badge/filter components all import from
 * here without pulling the `personnummer` validator into client bundles.
 */
export const PII_KINDS = ["personnummer", "samordningsnummer", "email"] as const;

export type PiiKind = (typeof PII_KINDS)[number];

/** `{}` = scanned and clean. Keys present only for kinds that matched. */
export type PiiCounts = Partial<Record<PiiKind, number>>;

/**
 * The canonical unique values the scan matched, per kind — the per-document
 * slice of the deployment-wide PII register (`source_document.pii_matches`).
 * Values are canonical (`canonicalize` in scan.ts: lowercased emails,
 * century-resolved `YYYYMMDD-NNNC` identity numbers) and sorted, so the
 * `@>` containment probe the GIN index serves never misses on formatting.
 * `{}` = scanned and clean. NULL column = row predates the register
 * (the `bun run pii:backfill` cursor).
 */
export type PiiMatches = Partial<Record<PiiKind, string[]>>;

/**
 * The loaded safe list (`pii_safe_value` rows) in membership-check form:
 * a set of `piiSafeKey(kind, value)` strings. Kept dependency-free here so
 * the pure scanner (scan.ts) and the DB-backed loader (safe-list.ts) share
 * the shape without scan.ts importing the database client.
 */
export type PiiSafeSet = ReadonlySet<string>;

export const EMPTY_PII_SAFE_SET: PiiSafeSet = new Set();

/** Membership key for a `PiiSafeSet`. Kinds contain no `:`, so this is unambiguous. */
export function piiSafeKey(kind: PiiKind, value: string): string {
  return `${kind}:${value}`;
}

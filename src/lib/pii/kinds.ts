/**
 * The personal-data kinds the ingest scan detects. Dependency-free on purpose:
 * the schema, the scanner, and the UI badge/filter components all import from
 * here without pulling the `personnummer` validator into client bundles.
 */
export const PII_KINDS = ["personnummer", "samordningsnummer", "email"] as const;

export type PiiKind = (typeof PII_KINDS)[number];

/** `{}` = scanned and clean. Keys present only for kinds that matched. */
export type PiiCounts = Partial<Record<PiiKind, number>>;

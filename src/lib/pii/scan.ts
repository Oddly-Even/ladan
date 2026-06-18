/**
 * Programmatic personal-data scan and masking for ingested content (no LLM
 * involved).
 *
 * Storage model: `source_document.raw_text` always holds the unmodified
 * original, and `masked_text` holds the masked variant ONLY when masking
 * changed something (`maskedTextOrNull`). Index-derived artifacts (chunks,
 * embeddings) and LLM-facing reads use COALESCE(masked_text, raw_text) — see
 * `indexedTextSql` in src/lib/pii/list.ts. Keeping the original makes masking
 * a rebuildable pipeline step: `bun run pii:remask` reapplies the current
 * `PII_MASK_KINDS` retroactively without re-fetching anything.
 *
 * `scanPiiMatches` runs at every `source_document` upsert against the
 * ORIGINAL text and records the canonical unique matches per kind
 * (`pii_matches`) plus per-kind counts (`pii_counts`). The matches column is
 * the deployment-wide PII register backing the Compliance UI ("which
 * documents contain identifier X") and the safe-list resync — see
 * docs/personal-data.md for the protections around that register.
 *
 * The operator-maintained safe list (`pii_safe_value`, loaded as a
 * `PiiSafeSet` by safe-list.ts) feeds both directions: safe values are
 * excluded from `pii_counts` (they no longer flag the document) and skipped
 * by `maskPii` (they stay readable in chunks and answers). `pii_matches`
 * always stores the RAW scan result including safe values — that is what lets
 * a safe-list removal find the affected documents again.
 *
 * Detection targets:
 * - Swedish personnummer / samordningsnummer: a broad digit-candidate regex
 *   followed by full validation (Luhn + date validity, 10/12-digit forms, `+`
 *   century separator, coordination day+60) via the `personnummer` package, so
 *   invoice numbers, phone numbers, and random digit runs don't flag.
 * - Email addresses: the same pattern the audit redactor masks with. Not
 *   masked by default — contact addresses are real content on municipal pages.
 *
 * Phone numbers are a deliberate non-goal: Swedish phone formats have no
 * checksum, overlap with organisationsnummer / bankgiro / OCR references, and
 * municipal pages list office numbers everywhere — the flag would fire on
 * nearly every page and destroy the signal.
 */
import Personnummer from "personnummer";
import { loadConfig } from "@/lib/config";
import { EMAIL_RE } from "./patterns";
import {
  EMPTY_PII_SAFE_SET,
  piiSafeKey,
  type PiiCounts,
  type PiiKind,
  type PiiMatches,
  type PiiSafeSet,
} from "./kinds";

export type { PiiCounts, PiiKind, PiiMatches, PiiSafeSet } from "./kinds";

/**
 * Candidate shapes: 10 or 12 digits with an optional `-`/`+` separator before
 * the last four. Greedy `\d{6,8}` backtracks so both separated and
 * unseparated forms of both lengths match. Validation kills false positives.
 */
export const CANDIDATE_RE = /\b\d{6,8}[-+]?\d{4}\b/g;

const PNR_OPTIONS = { allowCoordinationNumber: true, allowInterimNumber: false };

/**
 * Placeholders `maskPii` writes into the indexed variant. Swedish because they
 * surface verbatim in chunks, citations, and grounded answers.
 */
export const PII_MASK_TOKENS: Record<PiiKind, string> = {
  personnummer: "[maskerat personnummer]",
  samordningsnummer: "[maskerat samordningsnummer]",
  email: "[maskerad e-postadress]",
};

type ParsedPnr = ReturnType<typeof Personnummer.parse>;

/**
 * Canonical register/safe-list form of an identity number: the century-
 * resolved 12-digit form with the standard separator (`19121212-1212`). The
 * 10- and 12-digit spellings of one number canonicalize identically, so the
 * register dedups across formats and the `@>` containment probe never misses.
 */
function canonicalPnr(parsed: ParsedPnr): string {
  return `${parsed.fullYear}${parsed.month}${parsed.day}-${parsed.num}${parsed.check}`;
}

function pnrKind(parsed: ParsedPnr): "personnummer" | "samordningsnummer" {
  return parsed.isCoordinationNumber() ? "samordningsnummer" : "personnummer";
}

/**
 * Canonicalize an operator-entered value for the safe list (`pii_safe_value`)
 * so it matches what the scanner stores in `pii_matches`. Returns null when
 * the value is not a valid instance of the kind (wrong checksum, a
 * coordination number entered under `personnummer`, a malformed email).
 */
export function canonicalizePiiValue(kind: PiiKind, raw: string): string | null {
  const value = raw.trim();
  if (kind === "email") {
    EMAIL_RE.lastIndex = 0;
    const match = EMAIL_RE.exec(value);
    return match && match[0] === value ? value.toLowerCase() : null;
  }
  if (!Personnummer.valid(value, PNR_OPTIONS)) return null;
  const parsed = Personnummer.parse(value, PNR_OPTIONS);
  return pnrKind(parsed) === kind ? canonicalPnr(parsed) : null;
}

/**
 * The raw scan: canonical unique matches per kind, sorted. Pure detection —
 * the safe list does NOT filter this (see the module doc), only the derived
 * counts and the masking.
 */
export function scanPiiMatches(text: string): PiiMatches {
  const found: Record<PiiKind, Set<string>> = {
    personnummer: new Set(),
    samordningsnummer: new Set(),
    email: new Set(),
  };
  for (const match of text.matchAll(CANDIDATE_RE)) {
    const candidate = match[0];
    if (!Personnummer.valid(candidate, PNR_OPTIONS)) continue;
    const parsed = Personnummer.parse(candidate, PNR_OPTIONS);
    found[pnrKind(parsed)].add(canonicalPnr(parsed));
  }
  for (const match of text.matchAll(EMAIL_RE)) {
    found.email.add(match[0].toLowerCase());
  }

  const matches: PiiMatches = {};
  for (const kind of Object.keys(found) as PiiKind[]) {
    if (found[kind].size > 0) matches[kind] = [...found[kind]].sort();
  }
  return matches;
}

/**
 * Per-kind counts over a scan result, excluding safe-listed values — the
 * `pii_counts` column. A document whose only matches are safe is "scanned and
 * clean" (`{}`), so the badge/filter surfaces only actionable personal data.
 */
export function piiCountsOf(matches: PiiMatches, safe: PiiSafeSet = EMPTY_PII_SAFE_SET): PiiCounts {
  const counts: PiiCounts = {};
  for (const [kind, values] of Object.entries(matches) as [PiiKind, string[]][]) {
    const count = values.filter((v) => !safe.has(piiSafeKey(kind, v))).length;
    if (count > 0) counts[kind] = count;
  }
  return counts;
}

export function scanPii(text: string, safe: PiiSafeSet = EMPTY_PII_SAFE_SET): PiiCounts {
  return piiCountsOf(scanPiiMatches(text), safe);
}

/**
 * Replace validated matches of the configured kinds (`PII_MASK_KINDS`) with
 * their placeholder, leaving safe-listed values readable. Deterministic, so
 * re-applying the same config converges and content-hash dedup keeps working
 * across re-crawls and re-pushes.
 */
export function maskPii(
  text: string,
  kinds?: readonly PiiKind[],
  safe: PiiSafeSet = EMPTY_PII_SAFE_SET,
): string {
  const enabled = new Set(kinds ?? loadConfig().PII_MASK_KINDS);
  if (enabled.size === 0) return text;

  let out = text;
  if (enabled.has("personnummer") || enabled.has("samordningsnummer")) {
    out = out.replace(CANDIDATE_RE, (candidate) => {
      if (!Personnummer.valid(candidate, PNR_OPTIONS)) return candidate;
      const parsed = Personnummer.parse(candidate, PNR_OPTIONS);
      const kind = pnrKind(parsed);
      if (!enabled.has(kind)) return candidate;
      return safe.has(piiSafeKey(kind, canonicalPnr(parsed))) ? candidate : PII_MASK_TOKENS[kind];
    });
  }
  if (enabled.has("email")) {
    out = out.replace(EMAIL_RE, (address) =>
      safe.has(piiSafeKey("email", address.toLowerCase())) ? address : PII_MASK_TOKENS.email,
    );
  }
  return out;
}

/**
 * The value for `source_document.masked_text`: the masked variant when
 * masking changed something, NULL otherwise (readers fall back to the
 * original via COALESCE).
 */
export function maskedTextOrNull(
  text: string,
  kinds?: readonly PiiKind[],
  safe: PiiSafeSet = EMPTY_PII_SAFE_SET,
): string | null {
  const masked = maskPii(text, kinds, safe);
  return masked === text ? null : masked;
}

/**
 * Canonical fingerprint of a masking config, stored per document row
 * (`source_document.pii_mask_config`) so the remask job can skip rows already
 * masked under the current setting. "" = masking off. Safe-list state is
 * deliberately NOT part of the key: a safe-list change instead NULLs the
 * stamp on exactly the affected rows (`resyncDocumentsForSafeValue`), which
 * marks them stale under any config.
 */
export function maskConfigKey(kinds?: readonly PiiKind[]): string {
  return [...new Set(kinds ?? loadConfig().PII_MASK_KINDS)].sort().join(",");
}

/** The columns every scanning upsert spreads into `values` and `set`. */
export function piiColumns(
  text: string,
  safe: PiiSafeSet = EMPTY_PII_SAFE_SET,
): { piiCounts: PiiCounts; piiMatches: PiiMatches; piiScannedAt: Date } {
  const piiMatches = scanPiiMatches(text);
  return { piiCounts: piiCountsOf(piiMatches, safe), piiMatches, piiScannedAt: new Date() };
}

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
 * `scanPii` runs at every `source_document` upsert against the ORIGINAL text
 * and records kinds + unique-match counts ONLY — never the matched values. A
 * table of extracted personnummer would itself be a sensitive register, and
 * even partially masked samples encode birth dates.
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
import type { PiiCounts, PiiKind } from "./kinds";

export type { PiiCounts, PiiKind } from "./kinds";

/**
 * Candidate shapes: 10 or 12 digits with an optional `-`/`+` separator before
 * the last four. Greedy `\d{6,8}` backtracks so both separated and
 * unseparated forms of both lengths match. Validation kills false positives.
 */
const CANDIDATE_RE = /\b\d{6,8}[-+]?\d{4}\b/g;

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

function classifyCandidate(candidate: string): "personnummer" | "samordningsnummer" | null {
  if (!Personnummer.valid(candidate, PNR_OPTIONS)) return null;
  return Personnummer.parse(candidate, PNR_OPTIONS).isCoordinationNumber()
    ? "samordningsnummer"
    : "personnummer";
}

export function scanPii(text: string): PiiCounts {
  const personnummer = new Set<string>();
  const samordningsnummer = new Set<string>();
  for (const match of text.matchAll(CANDIDATE_RE)) {
    const candidate = match[0];
    if (!Personnummer.valid(candidate, PNR_OPTIONS)) continue;
    const parsed = Personnummer.parse(candidate, PNR_OPTIONS);
    // Dedup on the century-resolved identity so the 10- and 12-digit forms
    // of one number count once.
    const key = `${parsed.fullYear}${parsed.month}${parsed.day}${parsed.num}${parsed.check}`;
    if (parsed.isCoordinationNumber()) samordningsnummer.add(key);
    else personnummer.add(key);
  }

  const emails = new Set<string>();
  for (const match of text.matchAll(EMAIL_RE)) {
    emails.add(match[0].toLowerCase());
  }

  const counts: PiiCounts = {};
  if (personnummer.size > 0) counts.personnummer = personnummer.size;
  if (samordningsnummer.size > 0) counts.samordningsnummer = samordningsnummer.size;
  if (emails.size > 0) counts.email = emails.size;
  return counts;
}

/**
 * Replace validated matches of the configured kinds (`PII_MASK_KINDS`) with
 * their placeholder. Deterministic, so re-applying the same config converges
 * and content-hash dedup keeps working across re-crawls and re-pushes.
 */
export function maskPii(text: string, kinds?: readonly PiiKind[]): string {
  const enabled = new Set(kinds ?? loadConfig().PII_MASK_KINDS);
  if (enabled.size === 0) return text;

  let out = text;
  if (enabled.has("personnummer") || enabled.has("samordningsnummer")) {
    out = out.replace(CANDIDATE_RE, (candidate) => {
      const kind = classifyCandidate(candidate);
      return kind && enabled.has(kind) ? PII_MASK_TOKENS[kind] : candidate;
    });
  }
  if (enabled.has("email")) {
    out = out.replace(EMAIL_RE, PII_MASK_TOKENS.email);
  }
  return out;
}

/**
 * The value for `source_document.masked_text`: the masked variant when
 * masking changed something, NULL otherwise (readers fall back to the
 * original via COALESCE).
 */
export function maskedTextOrNull(text: string, kinds?: readonly PiiKind[]): string | null {
  const masked = maskPii(text, kinds);
  return masked === text ? null : masked;
}

/**
 * Canonical fingerprint of a masking config, stored per document row
 * (`source_document.pii_mask_config`) so the remask job can skip rows already
 * masked under the current setting. "" = masking off.
 */
export function maskConfigKey(kinds?: readonly PiiKind[]): string {
  return [...new Set(kinds ?? loadConfig().PII_MASK_KINDS)].sort().join(",");
}

/** The two columns every scanning upsert spreads into `values` and `set`. */
export function piiColumns(text: string): { piiCounts: PiiCounts; piiScannedAt: Date } {
  return { piiCounts: scanPii(text), piiScannedAt: new Date() };
}

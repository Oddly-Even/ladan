/**
 * Shared PII text patterns. Lives here (not in `src/lib/audit/redact.ts`) so
 * the audit redactor and the ingest PII scanner match the same email shape and
 * cannot drift.
 *
 * Personnummer patterns are deliberately NOT shared: redaction wants the
 * over-matching separator-required form (false positives are fine when
 * masking), while detection wants validated matches (Luhn + date) so the
 * operator-facing flag stays trustworthy. See `src/lib/pii/scan.ts`.
 */

/** Loose email matcher — adequate for redaction (over-matches deliberately). */
export const EMAIL_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

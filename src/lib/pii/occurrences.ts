/**
 * Deriving "the value in its context" for the Compliance UI — read-side only.
 *
 * The PII register stores per-document matched values (`pii_matches`), not
 * where in the text each one sits. But `source_document.raw_text` always holds
 * the unmodified original (see scan.ts), so the surrounding-text snippet and
 * the nearest section heading are recoverable on read without any scan-time
 * capture: re-run the same detection regexes against the stored text, take the
 * first occurrence's offset, and slice a window around it.
 *
 * These helpers are pure string functions so they unit-test without a database
 * (`listOccurrencesForPiiValue` in register.ts is the DB-facing caller).
 */
import { CANDIDATE_RE, canonicalizePiiValue } from "./scan";
import { EMAIL_RE } from "./patterns";
import type { PiiKind } from "./kinds";

export type PiiOccurrenceSpan = { index: number; length: number };
export type PiiSnippet = { before: string; match: string; after: string };

/** Chars of context kept on each side of the match. */
const SNIPPET_WINDOW = 64;

/**
 * Fresh, locally-owned copies of the detection patterns. The shared `EMAIL_RE`
 * / `CANDIDATE_RE` are stateful globals (`canonicalizePiiValue` runs `exec` on
 * them and leaves `lastIndex` advanced), and `String.prototype.matchAll`
 * inherits the source regex's `lastIndex` — so iterating the shared instances
 * could silently start mid-string. Same pattern, isolated state.
 */
const emailMatcher = () => new RegExp(EMAIL_RE.source, EMAIL_RE.flags);
const candidateMatcher = () => new RegExp(CANDIDATE_RE.source, CANDIDATE_RE.flags);

/**
 * Offset of the first place `value` (already canonical) appears in `text`,
 * matching the literal spelling as written so the highlight covers the real
 * characters, not the canonical form. Emails compare case-insensitively;
 * identity numbers canonicalize each candidate (10- and 12-digit spellings of
 * one number share a canonical form). Returns null when the value isn't found
 * — e.g. it only existed in a sibling document, or normalization diverged.
 */
export function findFirstOccurrence(
  text: string,
  kind: PiiKind,
  value: string,
): PiiOccurrenceSpan | null {
  if (kind === "email") {
    const target = value.toLowerCase();
    for (const m of text.matchAll(emailMatcher())) {
      if (m.index !== undefined && m[0].toLowerCase() === target) {
        return { index: m.index, length: m[0].length };
      }
    }
    return null;
  }
  for (const m of text.matchAll(candidateMatcher())) {
    if (m.index !== undefined && canonicalizePiiValue(kind, m[0]) === value) {
      return { index: m.index, length: m[0].length };
    }
  }
  return null;
}

function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, " ");
}

/**
 * A one-line window around the match: `{before}{match}{after}`, whitespace
 * collapsed (newlines become spaces) and an ellipsis added on any side that was
 * cut off mid-text. The `match` slice is the literal matched text for the
 * highlight.
 */
export function buildSnippet(text: string, index: number, length: number): PiiSnippet {
  const beforeStart = Math.max(0, index - SNIPPET_WINDOW);
  const afterEnd = Math.min(text.length, index + length + SNIPPET_WINDOW);

  const before = collapseWhitespace(text.slice(beforeStart, index)).replace(/^ /, "");
  const match = collapseWhitespace(text.slice(index, index + length));
  const after = collapseWhitespace(text.slice(index + length, afterEnd)).replace(/ $/, "");

  return {
    before: (beforeStart > 0 ? "…" : "") + before,
    match,
    after: after + (afterEnd < text.length ? "…" : ""),
  };
}

/** Markdown ATX heading: `## Title` (trailing `#` of a closed heading dropped). */
const HEADING_SOURCE = "^[ \\t]{0,3}#{1,6}[ \\t]+(.+?)[ \\t]*#*[ \\t]*$";

/**
 * The text of the last markdown heading that starts before `index` — the
 * section the match sits under. Null when no heading precedes it (e.g. a flat
 * document or a position above the first heading).
 */
export function nearestSectionLabel(text: string, index: number): string | null {
  let label: string | null = null;
  for (const m of text.matchAll(new RegExp(HEADING_SOURCE, "gm"))) {
    if (m.index === undefined || m.index >= index) break;
    label = (m[1] ?? "").trim();
  }
  return label;
}

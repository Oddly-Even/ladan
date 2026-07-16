/**
 * Redact PII / secrets from audit-row params before storage.
 *
 * Three layers in one tree walk:
 *   1. Key-based — if the property name (case-insensitive) is on the
 *      `SENSITIVE_KEYS` list, the value is replaced wholesale with
 *      `[REDACTED]` regardless of content.
 *   2. Value-pattern — Swedish personnummer (10 or 12 digit forms),
 *      emails, and bearer-token-shaped strings.
 *   3. SQL-aware — when the row carries `params.sql` (the `query_table`
 *      MCP tool) the SQL is parsed once, single-quoted literal values
 *      are value-redacted, and the rest of the statement passes
 *      through. Standard PII pattern redaction would mangle valid SQL
 *      (`WHERE personnummer = '...'` would lose the identifier), which
 *      is why this branch exists.
 *
 * Output is always a fresh value; the input tree is not mutated.
 *
 * Size guard: any string field longer than `MAX_STRING_LEN` is
 * truncated with a "…[truncated]" suffix. Avoids unbounded jsonb rows
 * when a tool echoes large content back.
 */

import { EMAIL_RE } from "@/lib/pii/patterns";

const CENSOR = "[REDACTED]";
const MAX_STRING_LEN = 4096;

const SENSITIVE_KEYS = new Set(
  [
    "authorization",
    "bearer",
    "token",
    "admintoken",
    "admin_token",
    "servicekey",
    "service_key",
    "password",
    "apiKey",
    "api_key",
    "secret",
    "x-api-key",
    "cookie",
    "set-cookie",
    "proxy-authorization",
  ].map((k) => k.toLowerCase()),
);

// Personnummer: YYMMDD-XXXX or YYYYMMDD-XXXX (the dash may be a "+" for
// people over 100). Match on word boundaries so we don't catch random
// 10-digit sequences embedded in URLs. Deliberately NOT the validated
// matcher from src/lib/pii/scan.ts: redaction wants to over-match.
const PERSONNUMMER_RE = /\b(?:\d{6}|\d{8})[-+]\d{4}\b/g;
// EMAIL_RE is shared with the ingest PII scanner (src/lib/pii/patterns.ts).
// Long alphanumerics that smell like API keys / bearers (sk-..., 32+ hex,
// long base64-ish blobs). Pure heuristic; over-redacts deliberately.
const HIGH_ENTROPY_RE = /\b(?:sk-[A-Za-z0-9_-]{20,}|[A-Fa-f0-9]{32,}|[A-Za-z0-9+/=_-]{40,})\b/g;

// Exemption for the 40+-char alternative: a long all-lowercase hyphenated
// slug ("kolada-utbildning-och-arbetsliv-g2kpi113810.csv") is a filename or
// URL path segment, not a credential — real tokens are mixed-case or
// separator-free (a random 40-char base64url blob is all-lowercase+digits
// with 2+ hyphens with probability ~1e-10). Without this, dataset filenames
// in query text land as [REDACTED] and make Insikter unreadable.
const READABLE_SLUG_RE = /^[a-z0-9]{1,24}(?:-[a-z0-9]{1,24}){2,}(?:\.[a-z0-9]{1,8})?$/;

export type RedactOptions = {
  /**
   * When true, also redact email addresses. Defaults to true (strict
   * profile). Set false if a deployment treats internal email as not
   * personally identifying.
   */
  redactEmails?: boolean;
};

export function redactAuditParams(input: unknown, opts: RedactOptions = {}): unknown {
  const redactEmails = opts.redactEmails ?? true;
  // Defensive clone catches circular refs early (structuredClone throws on
  // cycles) so we never infinite-recurse in walk(). The recorder catches
  // the throw and fails open.
  const cloned = input && typeof input === "object" ? structuredClone(input) : input;
  return walk(cloned, redactEmails);
}

function walk(value: unknown, redactEmails: boolean, parentKey?: string): unknown {
  if (typeof value === "string") {
    return redactString(value, redactEmails, parentKey);
  }
  if (Array.isArray(value)) {
    return value.map((v) => walk(v, redactEmails));
  }
  if (value !== null && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = CENSOR;
      } else {
        out[k] = walk(v, redactEmails, k);
      }
    }
    return out;
  }
  return value;
}

function redactString(s: string, redactEmails: boolean, parentKey?: string): string {
  // SQL-aware path: the `params.sql` field of query_table inputs is
  // scrubbed at the *literal value* level so the surrounding statement
  // structure stays readable for auditors.
  if (parentKey === "sql") {
    s = redactSqlLiterals(s, (lit) => scrubPlain(lit, redactEmails));
  } else {
    s = scrubPlain(s, redactEmails);
  }
  return clamp(s);
}

function scrubPlain(s: string, redactEmails: boolean): string {
  let out = s.replace(PERSONNUMMER_RE, CENSOR);
  if (redactEmails) out = out.replace(EMAIL_RE, CENSOR);
  // The slug exemption never applies to `sk-`-prefixed matches: a lowercase
  // hyphenated provider key is exactly the shape the first alternative exists
  // to catch.
  out = out.replace(HIGH_ENTROPY_RE, (match) =>
    !match.startsWith("sk-") && READABLE_SLUG_RE.test(match) ? match : CENSOR,
  );
  return out;
}

function clamp(s: string): string {
  if (s.length <= MAX_STRING_LEN) return s;
  return s.slice(0, MAX_STRING_LEN) + "…[truncated]";
}

/**
 * Walk SQL char-by-char, find single-quoted literal runs (handling the
 * doubled-quote escape `''`), and apply `redactValue` to the contents
 * of each literal. Identifiers, keywords, operators, and numeric
 * literals pass through untouched. Bare strings outside any single-
 * quote run are also untouched (they're SQL syntax, not user data).
 *
 * Exposed for tests; callers should normally route through
 * `redactAuditParams`.
 */
export function redactSqlLiterals(sql: string, redactValue: (v: string) => string): string {
  let out = "";
  let i = 0;
  const n = sql.length;
  while (i < n) {
    const c = sql[i];
    // Skip line comments
    if (c === "-" && sql[i + 1] === "-") {
      const eol = sql.indexOf("\n", i);
      const end = eol === -1 ? n : eol;
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    // Skip block comments
    if (c === "/" && sql[i + 1] === "*") {
      const close = sql.indexOf("*/", i + 2);
      const end = close === -1 ? n : close + 2;
      out += sql.slice(i, end);
      i = end;
      continue;
    }
    // Skip double-quoted identifiers ("col name") — not data, don't scrub
    if (c === '"') {
      const start = i;
      i++;
      while (i < n) {
        if (sql[i] === '"') {
          if (sql[i + 1] === '"') {
            i += 2;
            continue;
          }
          i++;
          break;
        }
        i++;
      }
      out += sql.slice(start, i);
      continue;
    }
    if (c === "'") {
      // Collect the literal value (handling '' escapes).
      let lit = "";
      i++;
      while (i < n) {
        if (sql[i] === "'") {
          if (sql[i + 1] === "'") {
            lit += "''";
            i += 2;
            continue;
          }
          i++;
          break;
        }
        lit += sql[i]!;
        i++;
      }
      // Unescape doubled quotes for redaction, re-escape after.
      const unescaped = lit.replace(/''/g, "'");
      const redacted = redactValue(unescaped).replace(/'/g, "''");
      out += `'${redacted}'`;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

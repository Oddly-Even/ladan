/**
 * Redaction unit-ish coverage (no DB) for `redactAuditParams` and the
 * `redactSqlLiterals` helper. The audit log's compliance value depends
 * on these rules being right, so the table-driven fixtures are dense.
 */
import { describe, expect, it } from "vitest";
import { redactAuditParams, redactSqlLiterals } from "@/lib/audit/redact";

describe("redactAuditParams — key-based", () => {
  it("redacts top-level sensitive keys", () => {
    const out = redactAuditParams({
      query: "harmless",
      authorization: "Bearer abc",
      api_key: "sk-prod-12345",
    }) as Record<string, string>;
    expect(out.query).toBe("harmless");
    expect(out.authorization).toBe("[REDACTED]");
    expect(out.api_key).toBe("[REDACTED]");
  });

  it("redacts nested sensitive keys", () => {
    const out = redactAuditParams({
      headers: {
        Authorization: "Bearer abc",
        cookie: "session=xyz",
      },
      user: { name: "Anna" },
    }) as { headers: Record<string, string>; user: { name: string } };
    expect(out.headers.Authorization).toBe("[REDACTED]");
    expect(out.headers.cookie).toBe("[REDACTED]");
    expect(out.user.name).toBe("Anna");
  });

  it("does not mutate the input", () => {
    const input = { token: "secret" };
    redactAuditParams(input);
    expect(input.token).toBe("secret");
  });
});

describe("redactAuditParams — pattern-based", () => {
  it("redacts Swedish personnummer (10-digit form)", () => {
    const out = redactAuditParams({ note: "id 700101-1234 found" }) as { note: string };
    expect(out.note).toBe("id [REDACTED] found");
  });

  it("redacts Swedish personnummer (12-digit form)", () => {
    const out = redactAuditParams({ note: "19700101-1234" }) as { note: string };
    expect(out.note).toBe("[REDACTED]");
  });

  it("redacts emails by default", () => {
    const out = redactAuditParams({ msg: "contact anna@kommun.se" }) as { msg: string };
    expect(out.msg).toBe("contact [REDACTED]");
  });

  it("skips email redaction when opted out", () => {
    const out = redactAuditParams({ msg: "anna@kommun.se" }, { redactEmails: false }) as {
      msg: string;
    };
    expect(out.msg).toBe("anna@kommun.se");
  });

  it("redacts high-entropy strings (sk-...)", () => {
    const out = redactAuditParams({ k: "sk-prod-abc1234567890XYZ" }) as { k: string };
    expect(out.k).toBe("[REDACTED]");
  });

  it("keeps long readable slugs (dataset filenames) — not credentials", () => {
    // 43 chars of hyphen-separated lowercase words: the dataset-filename shape
    // that used to land as [REDACTED] in query signals.
    const slug = "kolada-utbildning-och-arbetsliv-g2kpi113810.csv";
    const out = redactAuditParams({ q: `${slug} KPI_title N00905` }) as { q: string };
    expect(out.q).toContain(slug);
  });

  it("the slug exemption never applies to sk- keys or mixed-case blobs", () => {
    const out = redactAuditParams({
      // Lowercase hyphenated but sk--prefixed: still a provider-key shape.
      a: "sk-proj-abcdefgh-ijklmnop-qrstuvwx-yzabcdef",
      // Mixed case breaks the slug shape: stays redacted.
      b: "Kolada-Utbildning-Och-Arbetsliv-G2kpi113810x",
      // Separator-free base64-ish blob: stays redacted.
      c: "QWxhZGRpbjpvcGVuIHNlc2FtZUFsYWRkaW46b3Blbg",
    }) as { a: string; b: string; c: string };
    expect(out.a).toBe("[REDACTED]");
    expect(out.b).toBe("[REDACTED]");
    expect(out.c).toBe("[REDACTED]");
  });

  it("walks arrays", () => {
    const out = redactAuditParams({ list: ["plain", "700101-1234"] }) as { list: string[] };
    expect(out.list).toEqual(["plain", "[REDACTED]"]);
  });
});

describe("redactAuditParams — size guard", () => {
  it("truncates oversized strings", () => {
    // Build a string that won't be caught by the high-entropy regex
    // (which matches 40+ char alphanumeric runs). Use repeated word
    // tokens separated by spaces so each run stays short.
    const big = "lorem ipsum dolor ".repeat(2000);
    const out = redactAuditParams({ big }) as { big: string };
    expect(out.big.length).toBeLessThan(big.length);
    expect(out.big.endsWith("…[truncated]")).toBe(true);
  });
});

describe("redactSqlLiterals — SQL-aware", () => {
  it("redacts personnummer inside literals while keeping the WHERE clause structure", () => {
    const sql = "SELECT * FROM payroll WHERE personnummer = '700101-1234'";
    const out = redactSqlLiterals(sql, (v) =>
      v.replace(/\b(?:\d{6}|\d{8})[-+]\d{4}\b/g, "[REDACTED]"),
    );
    expect(out).toBe("SELECT * FROM payroll WHERE personnummer = '[REDACTED]'");
  });

  it("preserves SQL identifiers and keywords verbatim", () => {
    const sql = "SELECT col_a, col_b FROM t WHERE x > 10";
    const out = redactSqlLiterals(sql, () => "[REDACTED]");
    expect(out).toBe(sql);
  });

  it("handles doubled-quote escapes ('') correctly", () => {
    const sql = "SELECT * FROM t WHERE note = 'it''s mine'";
    const out = redactSqlLiterals(sql, (v) => `<${v}>`);
    expect(out).toBe("SELECT * FROM t WHERE note = '<it''s mine>'");
  });

  it("does not scrub identifiers in double quotes", () => {
    const sql = `SELECT "personnummer" FROM t WHERE id = 1`;
    const out = redactSqlLiterals(sql, () => "[REDACTED]");
    expect(out).toBe(sql);
  });

  it("handles multi-line queries", () => {
    const sql = `SELECT *
FROM t
WHERE email = 'foo@bar.se'
  AND active = TRUE`;
    const out = redactSqlLiterals(sql, (v) =>
      v.replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, "[REDACTED]"),
    );
    expect(out).toContain("'[REDACTED]'");
    expect(out).toContain("AND active = TRUE");
  });

  it("redactAuditParams routes params.sql through the SQL-aware path", () => {
    const out = redactAuditParams({
      sql: "SELECT * FROM payroll WHERE personnummer = '700101-1234'",
      arguments: ["plain"],
    }) as { sql: string; arguments: string[] };
    expect(out.sql).toBe("SELECT * FROM payroll WHERE personnummer = '[REDACTED]'");
    expect(out.arguments).toEqual(["plain"]);
  });

  it("ignores SQL comments verbatim", () => {
    const sql = "SELECT 1 -- 'fake literal in comment'\nFROM t";
    const out = redactSqlLiterals(sql, () => "[REDACTED]");
    expect(out).toBe(sql);
  });
});

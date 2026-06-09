/**
 * Audit recorder integration: insert rows, verify the chain, catch
 * tampering. Runs against the shared dev-container Postgres per the
 * repo's serial-tests convention.
 */
import { sql } from "drizzle-orm";
import { beforeAll, beforeEach, describe, expect, it } from "vitest";

import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { recordAudit, verifyChain } from "@/lib/audit/recorder";
import { logger } from "@/lib/logger";

beforeAll(async () => {
  await db.execute(sql`TRUNCATE audit_log RESTART IDENTITY`);
});

beforeEach(async () => {
  await db.execute(sql`TRUNCATE audit_log RESTART IDENTITY`);
});

describe("recordAudit — happy path", () => {
  it("inserts one row with redacted params and a non-zero row_hash", async () => {
    await recordAudit({
      action: "mcp.tool.call",
      actorKind: "api-key",
      actorRef: "server-123",
      sessionRef: "session-abc",
      toolName: "search_knowledge",
      params: { query: "hello", authorization: "Bearer secret" },
      result: "ok",
      latencyMs: 42,
    });
    const rows = await db.select().from(auditLog);
    expect(rows).toHaveLength(1);
    const r = rows[0]!;
    expect(r.action).toBe("mcp.tool.call");
    expect(r.toolName).toBe("search_knowledge");
    expect(r.result).toBe("ok");
    expect(r.latencyMs).toBe(42);
    expect((r.params as Record<string, string>).authorization).toBe("[REDACTED]");
    expect((r.params as Record<string, string>).query).toBe("hello");
    // First row: prev_hash is 32 zero bytes
    expect(Buffer.from(r.prevHash).equals(Buffer.alloc(32, 0))).toBe(true);
    expect(r.rowHash.length).toBe(32);
    expect(Buffer.from(r.rowHash).equals(Buffer.alloc(32, 0))).toBe(false);
  });

  it("chains 5 rows so each prev_hash matches the previous row_hash", async () => {
    for (let i = 0; i < 5; i++) {
      await recordAudit({
        action: "mcp.tool.call",
        actorKind: "api-key",
        actorRef: `server-${i}`,
        toolName: "search_knowledge",
        params: { i },
        result: "ok",
      });
    }
    const rows = await db.select().from(auditLog).orderBy(auditLog.seq);
    expect(rows).toHaveLength(5);
    for (let i = 1; i < rows.length; i++) {
      expect(Buffer.from(rows[i]!.prevHash).equals(Buffer.from(rows[i - 1]!.rowHash))).toBe(true);
    }
  });
});

describe("verifyChain", () => {
  it("returns no failures on a clean chain", async () => {
    for (let i = 0; i < 10; i++) {
      await recordAudit({
        action: "mcp.tool.call",
        actorKind: "api-key",
        toolName: "search_knowledge",
        params: { idx: i, q: `query-${i}` },
        result: "ok",
      });
    }
    const failures = await verifyChain();
    expect(failures).toEqual([]);
  });

  it("detects tampering when params are modified after the fact", async () => {
    await recordAudit({
      action: "mcp.tool.call",
      actorKind: "api-key",
      toolName: "search_knowledge",
      params: { q: "original" },
      result: "ok",
    });
    await recordAudit({
      action: "mcp.tool.call",
      actorKind: "api-key",
      toolName: "search_knowledge",
      params: { q: "next" },
      result: "ok",
    });
    // Tamper: rewrite the first row's params
    await db.execute(sql`UPDATE audit_log SET params = '{"q":"tampered"}'::jsonb WHERE seq = 1`);
    const failures = await verifyChain();
    expect(failures.length).toBeGreaterThan(0);
    expect(failures.some((f) => f.reason === "row_hash_mismatch")).toBe(true);
  });

  it("detects a hand-inserted row that bypassed the recorder", async () => {
    await recordAudit({
      action: "mcp.tool.call",
      actorKind: "api-key",
      toolName: "search_knowledge",
      params: { q: "a" },
      result: "ok",
    });
    // Inject a row with a wrong prev_hash
    await db.execute(sql`
      INSERT INTO audit_log
        (action, actor_kind, params, result, prev_hash, row_hash)
      VALUES
        ('mcp.tool.call', 'api-key', '{"q":"smuggled"}'::jsonb, 'ok',
         '\\x0000000000000000000000000000000000000000000000000000000000000000'::bytea,
         '\\x1111111111111111111111111111111111111111111111111111111111111111'::bytea)
    `);
    const failures = await verifyChain();
    expect(failures.length).toBeGreaterThan(0);
  });
});

describe("recordAudit — fail-open", () => {
  it("does not throw when params contain a circular reference", async () => {
    const circular: Record<string, unknown> = { ok: 1 };
    circular.self = circular;
    // structuredClone (used by redactor) rejects cycles; recorder swallows
    // and logs at ERROR. Mute the logger for the duration of this test so
    // the expected log line doesn't pollute CI output.
    const prevLevel = logger.level;
    logger.level = "silent";
    try {
      await recordAudit({
        action: "mcp.tool.call",
        actorKind: "api-key",
        toolName: "search_knowledge",
        params: circular,
        result: "ok",
      });
    } finally {
      logger.level = prevLevel;
    }
    // No row inserted (recorder failed open), no exception propagated.
    const rows = await db.select().from(auditLog);
    expect(rows).toHaveLength(0);
  });
});

describe("recordAudit — concurrency + encoding", () => {
  it("20 concurrent writers produce an intact chain with distinct prev_hashes", async () => {
    // The test that would catch a snapshot race in the locked read+insert:
    // without proper serialization two writers share a prev_hash and
    // verifyChain reports prev_hash_mismatch.
    await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        recordAudit({
          action: "mcp.tool.call",
          actorKind: "api-key",
          actorRef: `writer-${i}`,
          toolName: "search_knowledge",
          params: { i },
          result: "ok",
        }),
      ),
    );
    const rows = await db.select().from(auditLog);
    expect(rows).toHaveLength(20);
    const prevHashes = new Set(rows.map((r) => Buffer.from(r.prevHash).toString("hex")));
    expect(prevHashes.size).toBe(20);
    expect(await verifyChain()).toEqual([]);
  });

  it("hashes non-ASCII params byte-identically to the JS verifier", async () => {
    // Pins the UTF-8 bytea-param encoding of the canonical content: emoji
    // (non-BMP, incl. ZWJ sequences), Swedish åäö, and curly quotes must hash
    // the same server-side (digest) as client-side (createHash).
    await recordAudit({
      action: "mcp.tool.call",
      actorKind: "api-key",
      actorRef: "écho-åäö",
      toolName: "search_knowledge",
      params: { query: "öppettider 🎉  “quotes”", nested: { emoji: "👩‍👩‍👧‍👦" } },
      result: "ok",
    });
    expect(await verifyChain()).toEqual([]);
  });
});

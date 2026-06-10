/**
 * Append-only audit-log writer.
 *
 * Each call:
 *   1. Reads the current OTel trace context (NULL when no SDK is
 *      registered — fine; the linkage just stays empty until the SDK
 *      lights up).
 *   2. Redacts `params` via `redactAuditParams` and canonicalizes the
 *      content in JS (same bytes the verifier recomputes).
 *   3. Inside a transaction with a fixed advisory lock, ONE statement
 *      reads the most recent row's `row_hash` as `prev_hash` (32 zero
 *      bytes for an empty table) and INSERTs the row, computing
 *      `row_hash = sha256(prev_hash ‖ canonical_bytes)` server-side via
 *      pgcrypto's digest() — byte-identical to the verifier's JS
 *      createHash path. The advisory lock serializes concurrent writers
 *      so two inserts can never share the same `prev_hash`; it MUST stay
 *      a separate statement, because under READ COMMITTED a statement's
 *      snapshot is taken when the statement begins — folding the lock
 *      into the INSERT would let a writer blocked on the lock read the
 *      pre-lock last row and duplicate its prev_hash. The prev-hash read
 *      is a scalar subquery in VALUES (NOT a `WITH last ... SELECT FROM
 *      last`, which inserts zero rows on an empty table and would
 *      silently drop the first audit row under the fail-open catch).
 *   4. On any failure: logs at ERROR but does not throw — billing /
 *      tool-call paths must not fail because the audit table was
 *      unhappy. Failures still surface in logs, which feed OTel via
 *      the Pino instrumentation, so monitoring can alert.
 *
 * `verifyChain` re-walks the table and recomputes each row's hash to
 * catch tampering. Useful from integration tests and compliance tools.
 */
import { createHash } from "node:crypto";
import { sql } from "drizzle-orm";
import { trace } from "@opentelemetry/api";
import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";
import { logger } from "@/lib/logger";
import { canonicalize } from "./canonical";
import { redactAuditParams } from "./redact";
import type { AuditInput } from "./types";

const log = logger.child({ component: "audit-recorder" });

/**
 * Stable advisory lock key for the audit-log chain. Postgres advisory
 * locks live in their own keyspace; this single integer serializes
 * inserts across processes.
 */
const CHAIN_LOCK_KEY = 7234119283740125n;
/** Anchor the chain head to the structured log every Nth append. */
const ANCHOR_EVERY = 100n;

const ZERO_HASH: Buffer = Buffer.alloc(32, 0);

export async function recordAudit(input: AuditInput): Promise<void> {
  try {
    const span = trace.getActiveSpan();
    const ctx = span?.spanContext();
    const traceId = ctx?.traceId && ctx.traceId !== "0".repeat(32) ? ctx.traceId : null;
    const spanId = ctx?.spanId && ctx.spanId !== "0".repeat(16) ? ctx.spanId : null;

    const redactedParams = redactAuditParams(input.params);

    const content = {
      action: input.action,
      actorKind: input.actorKind,
      actorRef: input.actorRef ?? null,
      sessionRef: input.sessionRef ?? null,
      targetType: input.targetType ?? null,
      targetId: input.targetId ?? null,
      toolName: input.toolName ?? null,
      params: redactedParams,
      result: input.result,
      errorMessage: input.errorMessage ?? null,
      latencyMs: input.latencyMs ?? null,
      traceId,
      spanId,
      // Omit-when-absent (`undefined`, dropped by canonicalize) — NOT `null`.
      // This keeps the hashed content byte-identical to what pre-source_ip
      // rows produced, so `verifyChain` still passes for the whole history.
      sourceIp: input.sourceIp ?? undefined,
    };
    // A bytea param (not convert_to($text, 'UTF8'), which converts FROM the
    // database encoding) so the server hashes exactly the UTF-8 bytes the JS
    // verifier hashes.
    const canonicalBytes = Buffer.from(canonicalize(content), "utf8");
    const prevHashSql = sql`COALESCE((SELECT row_hash FROM audit_log ORDER BY seq DESC LIMIT 1), ${ZERO_HASH})`;

    const inserted = await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${CHAIN_LOCK_KEY})`);

      const [row] = await tx
        .insert(auditLog)
        .values({
          action: input.action,
          actorKind: input.actorKind,
          actorRef: input.actorRef ?? null,
          sessionRef: input.sessionRef ?? null,
          targetType: input.targetType ?? null,
          targetId: input.targetId ?? null,
          toolName: input.toolName ?? null,
          params: redactedParams as Record<string, unknown>,
          result: input.result,
          errorMessage: input.errorMessage ?? null,
          latencyMs: input.latencyMs ?? null,
          traceId,
          spanId,
          sourceIp: input.sourceIp ?? null,
          prevHash: prevHashSql,
          rowHash: sql`digest(${prevHashSql} || ${canonicalBytes}, 'sha256')`,
        })
        .returning({ seq: auditLog.seq, rowHash: auditLog.rowHash });
      return row ?? null;
    });

    // External anchor: the hash chain detects in-place edits, but an attacker
    // with DB write access could truncate the tail or rewrite the whole chain
    // self-consistently. Emitting the head (seq, row_hash) to the structured
    // log — which flows to the log backend, outside the database — makes that
    // detectable: an anchored head that no longer appears in the table is
    // proof of truncation. Every Nth append keeps the log volume trivial.
    if (inserted && inserted.seq % ANCHOR_EVERY === 0n) {
      log.info(
        { seq: inserted.seq.toString(), headHash: inserted.rowHash?.toString("hex") },
        "audit chain head anchor",
      );
    }
  } catch (err) {
    log.error(
      {
        err: err instanceof Error ? err.message : String(err),
        action: input.action,
      },
      "failed to record audit_log",
    );
  }
}

export type ChainVerificationFailure = {
  seq: bigint;
  reason: "prev_hash_mismatch" | "row_hash_mismatch";
};

/**
 * Walk the entire audit_log in seq order and verify the chain. Returns
 * the empty array when the chain is intact; otherwise one entry per
 * broken row.
 *
 * Test- and compliance-tool-facing. Production code does not call this
 * on the hot path.
 */
export async function verifyChain(): Promise<ChainVerificationFailure[]> {
  const rows = await db.select().from(auditLog).orderBy(auditLog.seq);

  const failures: ChainVerificationFailure[] = [];
  let expectedPrev: Buffer = ZERO_HASH;
  for (const r of rows) {
    if (!Buffer.from(r.prevHash).equals(expectedPrev)) {
      failures.push({ seq: r.seq, reason: "prev_hash_mismatch" });
    }
    const content = {
      action: r.action,
      actorKind: r.actorKind,
      actorRef: r.actorRef,
      sessionRef: r.sessionRef,
      targetType: r.targetType,
      targetId: r.targetId,
      toolName: r.toolName,
      params: r.params,
      result: r.result,
      errorMessage: r.errorMessage,
      latencyMs: r.latencyMs,
      traceId: r.traceId,
      spanId: r.spanId,
      // Mirror recordAudit's omit-when-absent: a null column (older rows, or
      // calls with no request context) drops the key so the hash matches.
      sourceIp: r.sourceIp ?? undefined,
    };
    const recomputed = createHash("sha256")
      .update(Buffer.from(r.prevHash))
      .update(canonicalize(content))
      .digest();
    if (!Buffer.from(r.rowHash).equals(recomputed)) {
      failures.push({ seq: r.seq, reason: "row_hash_mismatch" });
    }
    expectedPrev = Buffer.from(r.rowHash);
  }
  return failures;
}

// Re-export so call sites do `import {recordAudit, AuditInput} from "@/lib/audit"`
export type { AuditInput } from "./types";

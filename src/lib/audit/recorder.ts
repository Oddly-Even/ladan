/**
 * Append-only audit-log writer.
 *
 * Each call:
 *   1. Reads the current OTel trace context (NULL when no SDK is
 *      registered — fine; the linkage just stays empty until the SDK
 *      lights up).
 *   2. Redacts `params` via `redactAuditParams`.
 *   3. Inside a single transaction with a fixed advisory lock:
 *        - Reads the most recent row's `row_hash` as `prev_hash`
 *          (32 zero bytes for an empty table).
 *        - Computes `row_hash = sha256(prev_hash ‖ canonical(content))`.
 *        - INSERTs the row.
 *      The advisory lock serializes concurrent writers so two inserts
 *      can never share the same `prev_hash`.
 *   4. On any failure: logs at ERROR but does not throw — billing /
 *      tool-call paths must not fail because the audit table was
 *      unhappy. Failures still surface in logs, which feed OTel via
 *      the Pino instrumentation, so monitoring can alert.
 *
 * `verifyChain` re-walks the table and recomputes each row's hash to
 * catch tampering. Useful from integration tests and compliance tools.
 */
import { createHash } from "node:crypto";
import { desc, sql } from "drizzle-orm";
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

const ZERO_HASH: Buffer = Buffer.alloc(32, 0);

export async function recordAudit(input: AuditInput): Promise<void> {
  try {
    const span = trace.getActiveSpan();
    const ctx = span?.spanContext();
    const traceId = ctx?.traceId && ctx.traceId !== "0".repeat(32) ? ctx.traceId : null;
    const spanId = ctx?.spanId && ctx.spanId !== "0".repeat(16) ? ctx.spanId : null;

    const redactedParams = redactAuditParams(input.params);

    await db.transaction(async (tx) => {
      await tx.execute(sql`SELECT pg_advisory_xact_lock(${CHAIN_LOCK_KEY})`);

      const [last] = await tx
        .select({ rowHash: auditLog.rowHash })
        .from(auditLog)
        .orderBy(desc(auditLog.seq))
        .limit(1);

      const prevHash = last?.rowHash ?? ZERO_HASH;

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

      const rowHash = createHash("sha256").update(prevHash).update(canonicalize(content)).digest();

      await tx.insert(auditLog).values({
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
        prevHash,
        rowHash,
      });
    });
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

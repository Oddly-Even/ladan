/**
 * Read-side queries for the lean in-app audit viewer.
 *
 * This is the *thin* list — who/what/when plus the plane-2 join keys — not the
 * rich call tree (that lives in Langfuse, reached via the per-row trace link).
 * `params` (even redacted) is deliberately NOT selected: the list stays cheap
 * and leaks nothing extra. Rows come back newest-first by `seq` (the chain
 * order), filtered + paginated at the DB so a large `audit_log` stays fast.
 */
import { and, asc, count, desc, eq, gte, ilike, inArray, max, ne, or } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { auditLog } from "@/lib/db/schema";

export type AuditPeriod = "all" | "24h" | "7d" | "30d";

/**
 * Self-referential events hidden from the default ("all actions") view: every
 * operator page-load of the audit viewer records one, so left in they crowd out
 * the events an auditor actually cares about. Still reachable — pick the action
 * explicitly from the facet and the exclusion lifts.
 */
const DEFAULT_HIDDEN_ACTIONS = ["admin.audit.view", "admin.sessions.view"];

export type AuditListFilter = {
  /** Free text matched (case-insensitive) against action/actorRef/sessionRef/traceId/toolName. */
  q?: string;
  /** One or more exact `action` values (OR-matched); empty/undefined means any. */
  action?: string[];
  /** Restrict by outcome. */
  result?: "ok" | "error";
  /** Rolling window relative to now. */
  period?: AuditPeriod;
};

export type AuditListRow = {
  id: string;
  seq: string;
  ts: string;
  action: string;
  actorKind: string;
  actorRef: string | null;
  sessionRef: string | null;
  targetType: string | null;
  targetId: string | null;
  toolName: string | null;
  result: "ok" | "error";
  errorMessage: string | null;
  latencyMs: number | null;
  traceId: string | null;
  sourceIp: string | null;
};

export type AuditListResult = {
  rows: AuditListRow[];
  total: number;
};

const PERIOD_MS: Record<Exclude<AuditPeriod, "all">, number> = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

function buildWhere(filter: AuditListFilter) {
  const clauses = [];
  const q = filter.q?.trim();
  if (q) {
    const like = `%${q}%`;
    clauses.push(
      or(
        ilike(auditLog.action, like),
        ilike(auditLog.actorRef, like),
        ilike(auditLog.sessionRef, like),
        ilike(auditLog.traceId, like),
        ilike(auditLog.toolName, like),
      ),
    );
  }
  if (filter.action && filter.action.length > 0) {
    clauses.push(inArray(auditLog.action, filter.action));
  } else {
    // No explicit action picked → drop the noisy self-views from the default list.
    for (const action of DEFAULT_HIDDEN_ACTIONS) clauses.push(ne(auditLog.action, action));
  }
  if (filter.result) {
    clauses.push(eq(auditLog.result, filter.result));
  }
  if (filter.period && filter.period !== "all") {
    const since = new Date(Date.now() - PERIOD_MS[filter.period]);
    clauses.push(gte(auditLog.ts, since));
  }
  return clauses.length > 0 ? and(...clauses) : undefined;
}

export type AuditOrder = "newest" | "oldest";

export async function listAuditRows(
  filter: AuditListFilter,
  page: { page: number; pageSize: number },
  order: AuditOrder = "newest",
): Promise<AuditListResult> {
  const where = buildWhere(filter);
  const offset = (page.page - 1) * page.pageSize;
  // seq is monotonic + unique, so it doubles as the chronological key and a
  // deterministic tiebreaker — no secondary order needed.
  const orderBy = order === "oldest" ? asc(auditLog.seq) : desc(auditLog.seq);

  const [rows, [totalRow]] = await Promise.all([
    db
      .select({
        id: auditLog.id,
        seq: auditLog.seq,
        ts: auditLog.ts,
        action: auditLog.action,
        actorKind: auditLog.actorKind,
        actorRef: auditLog.actorRef,
        sessionRef: auditLog.sessionRef,
        targetType: auditLog.targetType,
        targetId: auditLog.targetId,
        toolName: auditLog.toolName,
        result: auditLog.result,
        errorMessage: auditLog.errorMessage,
        latencyMs: auditLog.latencyMs,
        traceId: auditLog.traceId,
        sourceIp: auditLog.sourceIp,
      })
      .from(auditLog)
      .where(where)
      .orderBy(orderBy)
      .limit(page.pageSize)
      .offset(offset),
    db.select({ value: count() }).from(auditLog).where(where),
  ]);

  return {
    rows: rows.map((r) => ({
      ...r,
      seq: r.seq.toString(),
      ts: r.ts.toISOString(),
    })),
    total: totalRow?.value ?? 0,
  };
}

/** Headline counters for the dashboard status card. */
export async function auditLogStats(): Promise<{ total: number; lastTs: string | null }> {
  const [row] = await db.select({ total: count(), lastTs: max(auditLog.ts) }).from(auditLog);
  return {
    total: row?.total ?? 0,
    lastTs: row?.lastTs ? new Date(row.lastTs).toISOString() : null,
  };
}

/**
 * Distinct `action` values present in the table, for the filter dropdown.
 * Reflects what actually happened rather than the full vocabulary, so the
 * facet stays short and relevant.
 */
export async function distinctAuditActions(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ action: auditLog.action })
    .from(auditLog)
    .orderBy(auditLog.action);
  return rows.map((r) => r.action);
}

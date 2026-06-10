/**
 * Built-in telemetry store — write/read/purge for `otel_span` / `otel_log`.
 *
 * Writes come from the OTLP ingest routes (`src/app/api/otlp/**`), reads from
 * the /observability operator page, and the purge from the recurring
 * `cleanup-otel-expired` job on the file-ingest worker.
 */
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lt, or, sql } from "drizzle-orm";

import { loadConfig } from "@/lib/config";
import { db } from "@/lib/db/client";
import { otelLog, otelSpan, type OtelSpanEvent } from "@/lib/db/schema";
import type { OtelLogRow, OtelSpanRow } from "./otlp-json";

/** Rows per INSERT statement — keeps the bind-parameter count bounded. */
const INSERT_CHUNK = 200;

function chunked<T>(rows: T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) out.push(rows.slice(i, i + INSERT_CHUNK));
  return out;
}

/**
 * Insert decoded spans. `ON CONFLICT DO NOTHING` on the (trace_id, span_id)
 * PK makes exporter retries (re-delivering an already-stored batch) idempotent.
 */
export async function insertOtelSpans(rows: OtelSpanRow[]): Promise<void> {
  for (const chunk of chunked(rows)) {
    await db.insert(otelSpan).values(chunk).onConflictDoNothing();
  }
}

export async function insertOtelLogs(rows: OtelLogRow[]): Promise<void> {
  for (const chunk of chunked(rows)) {
    await db.insert(otelLog).values(chunk);
  }
}

/**
 * Delete rows older than the retention window. Spans age on `started_at`,
 * logs on `ts`, so retention is by event time — an exporter that flushes a
 * backlog can't extend old telemetry's lifetime.
 */
export async function purgeExpiredOtel(
  retentionDays: number = loadConfig().OTEL_RETENTION_DAYS,
): Promise<{ spans: number; logs: number }> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000);
  const [spans, logs] = await Promise.all([
    db.delete(otelSpan).where(lt(otelSpan.startedAt, cutoff)),
    db.delete(otelLog).where(lt(otelLog.ts, cutoff)),
  ]);
  return { spans: spans.count, logs: logs.count };
}

// ---------------------------------------------------------------------------
// Read side (the /observability page)
// ---------------------------------------------------------------------------

export type OtelPeriod = "all" | "1h" | "24h" | "7d";

const PERIOD_MS: Record<Exclude<OtelPeriod, "all">, number> = {
  "1h": 60 * 60 * 1000,
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
};

function sinceOf(period: OtelPeriod | undefined): Date | null {
  if (!period || period === "all") return null;
  return new Date(Date.now() - PERIOD_MS[period]);
}

/**
 * OTLP severity buckets (first..last severityNumber). `error` deliberately
 * includes fatal — the operator filter cares about "bad", not the exact tier.
 */
export type OtelSeverity = "debug" | "info" | "warn" | "error";

const SEVERITY_RANGE: Record<OtelSeverity, [number, number]> = {
  debug: [1, 8], // trace + debug
  info: [9, 12],
  warn: [13, 16],
  error: [17, 24], // error + fatal
};

export function severityBucket(severityNumber: number): OtelSeverity {
  if (severityNumber >= 17) return "error";
  if (severityNumber >= 13) return "warn";
  if (severityNumber >= 9) return "info";
  return "debug";
}

export type OtelLogListFilter = {
  /** Free text matched (case-insensitive) against body / service / scope / trace id. */
  q?: string;
  severity?: OtelSeverity;
  service?: string;
  period?: OtelPeriod;
};

export type OtelLogListRow = {
  id: string;
  ts: string;
  severityNumber: number;
  severityText: string | null;
  body: string;
  traceId: string | null;
  service: string;
  scope: string | null;
};

function buildLogWhere(filter: OtelLogListFilter) {
  const clauses = [];
  const q = filter.q?.trim();
  if (q) {
    const like = `%${q}%`;
    clauses.push(
      or(
        ilike(otelLog.body, like),
        ilike(otelLog.service, like),
        ilike(otelLog.scope, like),
        ilike(otelLog.traceId, like),
      ),
    );
  }
  if (filter.severity) {
    const [lo, hi] = SEVERITY_RANGE[filter.severity];
    clauses.push(gte(otelLog.severityNumber, lo), sql`${otelLog.severityNumber} <= ${hi}`);
  }
  if (filter.service) clauses.push(eq(otelLog.service, filter.service));
  const since = sinceOf(filter.period);
  if (since) clauses.push(gte(otelLog.ts, since));
  return clauses.length > 0 ? and(...clauses) : undefined;
}

export async function listOtelLogs(
  filter: OtelLogListFilter,
  page: { page: number; pageSize: number },
): Promise<{ rows: OtelLogListRow[]; total: number }> {
  const where = buildLogWhere(filter);
  const [rows, [totalRow]] = await Promise.all([
    db
      .select({
        id: otelLog.id,
        ts: otelLog.ts,
        severityNumber: otelLog.severityNumber,
        severityText: otelLog.severityText,
        body: otelLog.body,
        traceId: otelLog.traceId,
        service: otelLog.service,
        scope: otelLog.scope,
      })
      .from(otelLog)
      .where(where)
      .orderBy(desc(otelLog.ts))
      .limit(page.pageSize)
      .offset((page.page - 1) * page.pageSize),
    db.select({ value: count() }).from(otelLog).where(where),
  ]);
  return {
    rows: rows.map((r) => ({ ...r, ts: r.ts.toISOString() })),
    total: totalRow?.value ?? 0,
  };
}

export type OtelTraceListFilter = {
  /** Free text matched against root-span name / service / trace id. */
  q?: string;
  status?: "ok" | "error";
  service?: string;
  period?: OtelPeriod;
};

export type OtelTraceListRow = {
  traceId: string;
  /** Root span fields. */
  name: string;
  service: string;
  startedAt: string;
  durationMs: number;
  statusCode: "unset" | "ok" | "error";
  /** Whole-trace aggregates. */
  spanCount: number;
  errorCount: number;
};

function buildTraceWhere(filter: OtelTraceListFilter) {
  const clauses = [isNull(otelSpan.parentSpanId)];
  const q = filter.q?.trim();
  if (q) {
    const like = `%${q}%`;
    clauses.push(
      or(ilike(otelSpan.name, like), ilike(otelSpan.service, like), ilike(otelSpan.traceId, like))!,
    );
  }
  // "error" means the trace went wrong anywhere; the root span often stays
  // `unset` while a child errored, so the filter checks the whole trace.
  if (filter.status === "error") {
    clauses.push(
      sql`EXISTS (SELECT 1 FROM ${otelSpan} e WHERE e.trace_id = ${otelSpan.traceId} AND e.status_code = 'error')`,
    );
  }
  if (filter.status === "ok") {
    clauses.push(
      sql`NOT EXISTS (SELECT 1 FROM ${otelSpan} e WHERE e.trace_id = ${otelSpan.traceId} AND e.status_code = 'error')`,
    );
  }
  if (filter.service) clauses.push(eq(otelSpan.service, filter.service));
  const since = sinceOf(filter.period);
  if (since) clauses.push(gte(otelSpan.startedAt, since));
  return and(...clauses);
}

export async function listOtelTraces(
  filter: OtelTraceListFilter,
  page: { page: number; pageSize: number },
): Promise<{ rows: OtelTraceListRow[]; total: number }> {
  const where = buildTraceWhere(filter);
  const [roots, [totalRow]] = await Promise.all([
    db
      .select({
        traceId: otelSpan.traceId,
        name: otelSpan.name,
        service: otelSpan.service,
        startedAt: otelSpan.startedAt,
        durationMs: otelSpan.durationMs,
        statusCode: otelSpan.statusCode,
      })
      .from(otelSpan)
      .where(where)
      .orderBy(desc(otelSpan.startedAt))
      .limit(page.pageSize)
      .offset((page.page - 1) * page.pageSize),
    db.select({ value: count() }).from(otelSpan).where(where),
  ]);

  const traceIds = roots.map((r) => r.traceId);
  const aggregates =
    traceIds.length > 0
      ? await db
          .select({
            traceId: otelSpan.traceId,
            spanCount: count(),
            errorCount:
              sql<number>`count(*) FILTER (WHERE ${otelSpan.statusCode} = 'error')`.mapWith(Number),
          })
          .from(otelSpan)
          .where(inArray(otelSpan.traceId, traceIds))
          .groupBy(otelSpan.traceId)
      : [];
  const byTrace = new Map(aggregates.map((a) => [a.traceId, a]));

  return {
    rows: roots.map((r) => ({
      ...r,
      startedAt: r.startedAt.toISOString(),
      spanCount: byTrace.get(r.traceId)?.spanCount ?? 1,
      errorCount: byTrace.get(r.traceId)?.errorCount ?? 0,
    })),
    total: totalRow?.value ?? 0,
  };
}

export type OtelTraceSpan = {
  traceId: string;
  spanId: string;
  parentSpanId: string | null;
  name: string;
  kind: string;
  service: string;
  scope: string | null;
  startedAt: string;
  durationMs: number;
  statusCode: "unset" | "ok" | "error";
  statusMessage: string | null;
  attributes: Record<string, unknown>;
  events: OtelSpanEvent[];
  /** Parent-chain depth within the fetched trace (root = 0). */
  depth: number;
};

/**
 * All spans of one trace, in start order, with depth resolved from the parent
 * chain (orphans — parent not yet ingested — sit at depth 0).
 */
export async function getOtelTraceSpans(traceId: string): Promise<OtelTraceSpan[]> {
  const rows = await db
    .select({
      traceId: otelSpan.traceId,
      spanId: otelSpan.spanId,
      parentSpanId: otelSpan.parentSpanId,
      name: otelSpan.name,
      kind: otelSpan.kind,
      service: otelSpan.service,
      scope: otelSpan.scope,
      startedAt: otelSpan.startedAt,
      durationMs: otelSpan.durationMs,
      statusCode: otelSpan.statusCode,
      statusMessage: otelSpan.statusMessage,
      attributes: otelSpan.attributes,
      events: otelSpan.events,
    })
    .from(otelSpan)
    .where(eq(otelSpan.traceId, traceId))
    .orderBy(asc(otelSpan.startedAt), asc(otelSpan.spanId));

  const present = new Map(rows.map((r) => [r.spanId, r]));
  const depthOf = (spanId: string): number => {
    let depth = 0;
    let current = present.get(spanId);
    while (current?.parentSpanId && present.has(current.parentSpanId) && depth < rows.length) {
      depth += 1;
      current = present.get(current.parentSpanId);
    }
    return depth;
  };

  return rows.map((r) => ({
    ...r,
    startedAt: r.startedAt.toISOString(),
    depth: depthOf(r.spanId),
  }));
}

/** Logs correlated to one trace, oldest-first (read alongside the span tree). */
export async function getOtelTraceLogs(traceId: string): Promise<OtelLogListRow[]> {
  const rows = await db
    .select({
      id: otelLog.id,
      ts: otelLog.ts,
      severityNumber: otelLog.severityNumber,
      severityText: otelLog.severityText,
      body: otelLog.body,
      traceId: otelLog.traceId,
      service: otelLog.service,
      scope: otelLog.scope,
    })
    .from(otelLog)
    .where(eq(otelLog.traceId, traceId))
    .orderBy(asc(otelLog.ts));
  return rows.map((r) => ({ ...r, ts: r.ts.toISOString() }));
}

/** Distinct `service.name` values across both signals, for the filter facet. */
export async function distinctOtelServices(): Promise<string[]> {
  const [spanServices, logServices] = await Promise.all([
    db.selectDistinct({ service: otelSpan.service }).from(otelSpan),
    db.selectDistinct({ service: otelLog.service }).from(otelLog),
  ]);
  return [...new Set([...spanServices, ...logServices].map((r) => r.service))].sort();
}

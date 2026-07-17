/**
 * Read-side queries for the grant session viewer (governance: walk a grant's
 * sessions and the retrieval chain behind each answer).
 *
 * A "session" is the set of `query_signal` rows sharing one `mcp_session_id`.
 * Each row is the per-query input→output record a knowledge tool wrote: the
 * (redacted) question, which tool ran, which sources came back, how grounded
 * the answer was, and the result. We attribute it to the authenticating grant
 * via `query_signal.api_key_id` (added alongside `trace_id`), so the list is a
 * clean `WHERE api_key_id = ?` rather than a join on session id.
 *
 * What lives here is the LIGHTWEIGHT tier. The answer *prose* and the full
 * prompt→chunks→answer call tree are not copied into SQL — they stay in
 * Langfuse (optional, ~30-day retention), reached per row via `trace_id`
 * (`langfuseTraceUrl`). This module powers the in-app browser; Langfuse is the
 * advanced escape hatch.
 *
 * The UI surface is gated by `SESSION_VIEWER_ENABLED`; the recording in
 * `recordQuerySignal` is NOT — it also backs Insikter gap-mining and the
 * personal-data explainability duty.
 */
import { and, asc, desc, eq, exists, gte, ilike, inArray, isNotNull, sql } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { apiKey, collection, querySignal, serviceChannel, usageEvent } from "@/lib/db/schema";
import { mapServicesByGrantIds, type ServiceRef } from "@/lib/services/relations";
import { langfuseTraceUrl } from "@/lib/audit/trace-url";
import { langfuseExportStatus } from "@/lib/otel/langfuse-status";
import type { GrantCostByCurrency } from "@/lib/usage/summary";
import type { QuerySignalToolKind, RetrievedSource } from "@/lib/analytics/query-signal";

export type SessionPeriod = "all" | "24h" | "7d" | "30d";

const PERIOD_MS: Record<Exclude<SessionPeriod, "all">, number> = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
};

export type SessionListOptions = {
  /** Restrict to one grant (the per-grant tab). Omit for the cross-grant browser. */
  grantId?: string;
  /** Restrict to sessions whose grant is a channel of this service. */
  serviceId?: string;
  /** Rolling window relative to now, matched on row `ts`. */
  period?: SessionPeriod;
  /** Case-insensitive substring on the (redacted) query text. */
  q?: string;
};

export type SessionSummary = {
  sessionId: string;
  grant: { id: string; name: string } | null;
  /** The grant's owning service, or null for a standalone grant. */
  service: ServiceRef | null;
  firstTs: string;
  lastTs: string;
  callCount: number;
  errorCount: number;
  collectionCount: number;
  cost: GrantCostByCurrency;
};

export type SessionListResult = {
  rows: SessionSummary[];
  total: number;
};

function buildWhere(opts: SessionListOptions) {
  const clauses = [isNotNull(querySignal.mcpSessionId)];
  if (opts.grantId) clauses.push(eq(querySignal.apiKeyId, opts.grantId));
  if (opts.serviceId) {
    clauses.push(
      exists(
        db
          .select({ one: sql`1` })
          .from(serviceChannel)
          .where(
            and(
              eq(serviceChannel.apiKeyId, querySignal.apiKeyId),
              eq(serviceChannel.serviceId, opts.serviceId),
            ),
          ),
      ),
    );
  }
  if (opts.period && opts.period !== "all") {
    clauses.push(gte(querySignal.ts, new Date(Date.now() - PERIOD_MS[opts.period])));
  }
  const q = opts.q?.trim();
  if (q) clauses.push(ilike(querySignal.queryText, `%${q}%`));
  return and(...clauses);
}

/**
 * Sessions newest-first, one row per `mcp_session_id`, with per-currency cost
 * folded in from `usage_event`. Paginated at the DB so a large table stays fast.
 */
export async function listSessions(
  opts: SessionListOptions,
  page: { page: number; pageSize: number },
): Promise<SessionListResult> {
  const where = buildWhere(opts);
  const offset = (page.page - 1) * page.pageSize;

  const [rows, [totalRow]] = await Promise.all([
    db
      .select({
        sessionId: querySignal.mcpSessionId,
        // One grant per session; max() collapses the group to it.
        apiKeyId: sql<string | null>`max(${querySignal.apiKeyId}::text)`,
        firstTs: sql<string>`min(${querySignal.ts})`,
        lastTs: sql<string>`max(${querySignal.ts})`,
        callCount: sql<number>`count(*)::int`,
        errorCount: sql<number>`count(*) filter (where ${querySignal.result} = 'error')::int`,
        collectionCount: sql<number>`count(distinct ${querySignal.collectionId})::int`,
      })
      .from(querySignal)
      .where(where)
      .groupBy(querySignal.mcpSessionId)
      .orderBy(desc(sql`max(${querySignal.ts})`))
      .limit(page.pageSize)
      .offset(offset),
    db
      .select({ value: sql<number>`count(distinct ${querySignal.mcpSessionId})::int` })
      .from(querySignal)
      .where(where),
  ]);

  const sessionIds = rows.map((r) => r.sessionId).filter((s): s is string => s !== null);
  const grantIds = rows.map((r) => r.apiKeyId).filter((g): g is string => g !== null);
  const [costBySession, grantNames, serviceByGrant] = await Promise.all([
    sessionCostMap(sessionIds),
    grantNameMap(grantIds),
    mapServicesByGrantIds(grantIds),
  ]);

  return {
    rows: rows.map((r) => ({
      sessionId: r.sessionId as string,
      grant: r.apiKeyId ? { id: r.apiKeyId, name: grantNames.get(r.apiKeyId) ?? r.apiKeyId } : null,
      service: (() => {
        const owner = r.apiKeyId ? serviceByGrant.get(r.apiKeyId) : undefined;
        return owner
          ? { id: owner.id, slug: owner.slug, name: owner.name, archived: owner.archived }
          : null;
      })(),
      firstTs: new Date(r.firstTs).toISOString(),
      lastTs: new Date(r.lastTs).toISOString(),
      callCount: r.callCount,
      errorCount: r.errorCount,
      collectionCount: r.collectionCount,
      cost: costBySession.get(r.sessionId as string) ?? [],
    })),
    total: totalRow?.value ?? 0,
  };
}

export type SessionCall = {
  id: string;
  ts: string;
  toolKind: QuerySignalToolKind;
  toolName: string | null;
  queryText: string;
  result: "ok" | "error" | "redirected";
  hitCount: number;
  topScore: number | null;
  groundedness: number | null;
  collectionId: string | null;
  collectionName: string | null;
  retrieved: RetrievedSource[] | null;
  /** Deep-link to the full Langfuse trace, when tracing is on and the row carries one. */
  traceUrl: string | null;
};

export type SessionDetail = {
  sessionId: string;
  grant: { id: string; name: string } | null;
  /** The grant's owning service, or null for a standalone grant. */
  service: ServiceRef | null;
  firstTs: string;
  lastTs: string;
  cost: GrantCostByCurrency;
  /** Whether Langfuse export is live — the UI hides trace columns when it is not. */
  langfuseEnabled: boolean;
  calls: SessionCall[];
};

/** The ordered call timeline for one session, or null when it has no rows. */
export async function getSession(sessionId: string): Promise<SessionDetail | null> {
  const rows = await db
    .select({
      id: querySignal.id,
      ts: querySignal.ts,
      toolKind: querySignal.toolKind,
      toolName: querySignal.toolName,
      queryText: querySignal.queryText,
      result: querySignal.result,
      hitCount: querySignal.hitCount,
      topScore: querySignal.topScore,
      groundedness: querySignal.groundedness,
      collectionId: querySignal.collectionId,
      retrieved: querySignal.retrieved,
      traceId: querySignal.traceId,
      apiKeyId: querySignal.apiKeyId,
    })
    .from(querySignal)
    .where(eq(querySignal.mcpSessionId, sessionId))
    .orderBy(asc(querySignal.ts));

  if (rows.length === 0) return null;

  const grantId = rows.find((r) => r.apiKeyId)?.apiKeyId ?? null;
  const collectionIds = [
    ...new Set(rows.map((r) => r.collectionId).filter((c): c is string => c !== null)),
  ];
  const [cost, grantNames, collectionNames, serviceByGrant] = await Promise.all([
    sessionCostMap([sessionId]),
    grantId ? grantNameMap([grantId]) : Promise.resolve(new Map<string, string>()),
    collectionNameMap(collectionIds),
    grantId ? mapServicesByGrantIds([grantId]) : Promise.resolve(new Map()),
  ]);

  const langfuseEnabled = langfuseExportStatus().enabled;

  return {
    sessionId,
    grant: grantId ? { id: grantId, name: grantNames.get(grantId) ?? grantId } : null,
    service: (() => {
      const owner = grantId ? serviceByGrant.get(grantId) : undefined;
      return owner
        ? { id: owner.id, slug: owner.slug, name: owner.name, archived: owner.archived }
        : null;
    })(),
    firstTs: rows[0]!.ts.toISOString(),
    lastTs: rows[rows.length - 1]!.ts.toISOString(),
    cost: cost.get(sessionId) ?? [],
    langfuseEnabled,
    calls: rows.map((r) => ({
      id: r.id,
      ts: r.ts.toISOString(),
      toolKind: r.toolKind,
      toolName: r.toolName,
      queryText: r.queryText,
      result: r.result,
      hitCount: r.hitCount,
      topScore: r.topScore,
      groundedness: r.groundedness,
      collectionId: r.collectionId,
      collectionName: r.collectionId ? (collectionNames.get(r.collectionId) ?? null) : null,
      retrieved: r.retrieved,
      traceUrl: langfuseEnabled ? langfuseTraceUrl(r.traceId) : null,
    })),
  };
}

/** Per-session serving cost (per currency), summed from `usage_event`. */
async function sessionCostMap(sessionIds: string[]): Promise<Map<string, GrantCostByCurrency>> {
  const out = new Map<string, GrantCostByCurrency>();
  if (sessionIds.length === 0) return out;
  const rows = await db
    .select({
      sessionId: usageEvent.mcpSessionId,
      currency: usageEvent.costCurrency,
      costTotal: sql<number>`COALESCE(SUM(${usageEvent.costTotal}), 0)::float8`,
    })
    .from(usageEvent)
    .where(and(inArray(usageEvent.mcpSessionId, sessionIds), isNotNull(usageEvent.costCurrency)))
    .groupBy(usageEvent.mcpSessionId, usageEvent.costCurrency);

  for (const r of rows) {
    if (!r.sessionId || !r.currency) continue;
    const list = out.get(r.sessionId) ?? [];
    list.push({ currency: r.currency, costTotal: r.costTotal });
    out.set(r.sessionId, list);
  }
  for (const list of out.values()) list.sort((a, b) => b.costTotal - a.costTotal);
  return out;
}

/**
 * Grants that have at least one recorded session, for the browser's grant
 * facet. Bounded by the grant count (one row per grant), name-sorted.
 */
export async function listSessionGrants(): Promise<{ id: string; name: string }[]> {
  const rows = await db
    .selectDistinct({ id: querySignal.apiKeyId })
    .from(querySignal)
    .where(isNotNull(querySignal.apiKeyId));
  const ids = rows.map((r) => r.id).filter((id): id is string => id !== null);
  const names = await grantNameMap(ids);
  return ids
    .map((id) => ({ id, name: names.get(id) ?? id }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

async function grantNameMap(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const rows = await db
    .select({ id: apiKey.id, name: apiKey.name })
    .from(apiKey)
    .where(inArray(apiKey.id, [...new Set(ids)]));
  for (const r of rows) out.set(r.id, r.name);
  return out;
}

async function collectionNameMap(ids: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (ids.length === 0) return out;
  const rows = await db
    .select({ id: collection.id, name: collection.name })
    .from(collection)
    .where(inArray(collection.id, ids));
  for (const r of rows) out.set(r.id, r.name);
  return out;
}

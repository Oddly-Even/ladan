/**
 * Single entry point for writing a `query_signal` row.
 *
 * One row is recorded per knowledge-tool invocation (`search_knowledge`,
 * `overview`, `deep_research`, `file_workbench_qa`) — but ONLY while the
 * operator's query-tracking opt-in is on (`query-tracking.ts`). It captures the
 * retrieval OUTCOME the audit log does not carry: how many results came back,
 * the top similarity score (when the tool has one), and the answer's
 * groundedness (when the optional check ran). The gap-mining job on the eval
 * worker reads these rows to cluster low-quality queries into themes.
 *
 * `queryText` is run through the audit redactor before storage, matching how
 * `audit_log.params` is scrubbed. Citizen questions are operator-internal
 * knowledge, but personnummer / emails / token-shaped strings are stripped.
 *
 * Failure mode: fail-OPEN. The tool call already succeeded for the caller, so
 * a bookkeeping failure must never turn a good answer into an error. Failures
 * land in `logger.error` so they surface in monitoring.
 */
import {
  and,
  desc,
  eq,
  exists,
  gte,
  ilike,
  isNotNull,
  lte,
  ne,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import { trace } from "@opentelemetry/api";
import { db } from "@/lib/db/client";
import { querySignal, serviceChannel } from "@/lib/db/schema";
import { redactAuditParams } from "@/lib/audit/redact";
import { isQueryTrackingEnabled } from "@/lib/analytics/query-tracking";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";

const log = logger.child({ component: "query-signal-recorder" });

export type QuerySignalToolKind =
  | "search_knowledge"
  | "overview"
  | "deep_research"
  | "file_workbench_qa";

/**
 * One source the tool returned for a query — the per-query input→output
 * record. Document/chunk ids are soft refs (no FK, matching `collectionId`);
 * url + title are denormalized so the insights UI still labels the source
 * after the document is deleted. Stored as a jsonb array on `query_signal`
 * so it rides the retention prune for free.
 */
export type RetrievedSource = {
  /** `source_document.id`, null for session-file hits. */
  sourceDocumentId: string | null;
  chunkId: string | null;
  score: number | null;
  sourceUrl: string;
  title: string | null;
};

/** Structural subset of `SearchHit` (src/lib/mcp/search-service.ts). */
type RetrievableHit = {
  source_url: string;
  title: string | null;
  score?: number | null;
  chunkId?: string | null;
  sourceDocumentId?: string | null;
};

/**
 * Project hits into the stored record, capped at `QUERY_SIGNAL_RETRIEVED_CAP`
 * (default 20). Empty input → null (column stays NULL).
 */
export function toRetrievedSources(hits: readonly RetrievableHit[]): RetrievedSource[] | null {
  if (hits.length === 0) return null;
  return hits.slice(0, loadConfig().QUERY_SIGNAL_RETRIEVED_CAP).map((h) => ({
    sourceDocumentId: h.sourceDocumentId ?? null,
    chunkId: h.chunkId ?? null,
    score: h.score ?? null,
    sourceUrl: h.source_url,
    title: h.title,
  }));
}

export type RecordQuerySignalInput = {
  toolKind: QuerySignalToolKind;
  toolName: string | null;
  /** Raw caller query — redacted here before insert. */
  query: string;
  mcpServerId?: string | null;
  mcpSessionId?: string | null;
  /** Authenticating grant (`api_key.id`), anchors the per-grant session viewer. */
  apiKeyId?: string | null;
  /** First collection the tool searched, a grouping hint. */
  collectionId?: string | null;
  hitCount: number;
  /** Top dense-similarity score, when the tool exposes one. */
  topScore?: number | null;
  /** Answer groundedness 0..1, when the optional check ran. */
  groundedness?: number | null;
  /** Sources the tool returned (see `toRetrievedSources`). */
  retrieved?: RetrievedSource[] | null;
  /**
   * `redirected` = the tool answered with a pointer to a better-suited tool
   * (e.g. `search_knowledge` over a tabular-only scope steering to the dataset
   * tools). A routing correction, not a retrieval outcome — never weak.
   */
  result: "ok" | "error" | "redirected";
};

export type QuerySignalRow = {
  id: string;
  ts: Date;
  toolKind: QuerySignalToolKind;
  toolName: string | null;
  queryText: string;
  collectionId: string | null;
  /** The authenticating grant — maps to an owning service via `service_channel`. */
  apiKeyId: string | null;
  hitCount: number;
  topScore: number | null;
  groundedness: number | null;
  retrieved: RetrievedSource[] | null;
  result: "ok" | "error" | "redirected";
};

export type ListQuerySignalsOptions = {
  toolKind?: QuerySignalToolKind;
  /** Substring match on the (redacted) query text — backs deep-links from an Insikter gap into its questions. */
  q?: string;
  /** Restrict to signals whose grant is a channel of this service. */
  serviceId?: string;
  limit?: number;
  offset?: number;
};

/** Paginated per-query log (newest first) — backs `/insights/queries`. */
export async function listQuerySignals(
  opts: ListQuerySignalsOptions = {},
): Promise<{ items: QuerySignalRow[]; total: number; limit: number; offset: number }> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const offset = Math.max(opts.offset ?? 0, 0);
  const filters: SQL[] = [];
  if (opts.toolKind) filters.push(eq(querySignal.toolKind, opts.toolKind) as SQL);
  const q = opts.q?.trim();
  if (q) filters.push(ilike(querySignal.queryText, `%${q}%`) as SQL);
  if (opts.serviceId) {
    filters.push(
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
      ) as SQL,
    );
  }
  const where = filters.length > 0 ? and(...filters) : undefined;

  const items = await db
    .select({
      id: querySignal.id,
      ts: querySignal.ts,
      toolKind: querySignal.toolKind,
      toolName: querySignal.toolName,
      queryText: querySignal.queryText,
      collectionId: querySignal.collectionId,
      apiKeyId: querySignal.apiKeyId,
      hitCount: querySignal.hitCount,
      topScore: querySignal.topScore,
      groundedness: querySignal.groundedness,
      retrieved: querySignal.retrieved,
      result: querySignal.result,
    })
    .from(querySignal)
    .where(where)
    .orderBy(desc(querySignal.ts))
    .limit(limit)
    .offset(offset);

  const [{ total } = { total: 0 }] = await db
    .select({ total: sql<number>`count(*)::int` })
    .from(querySignal)
    .where(where);

  return { items, total, limit, offset };
}

export async function recordQuerySignal(input: RecordQuerySignalInput): Promise<void> {
  // Opt-in gate (fail-closed): without the operator's explicit consent switch
  // no question text ever reaches the database. One choke point covers every
  // knowledge-tool call site.
  if (!(await isQueryTrackingEnabled())) return;
  try {
    // Reuse the audit redactor so the scrubbing rules can never drift between
    // the two stores. The redactor walks strings the same way for a bare value.
    const redacted = redactAuditParams({ query: input.query }) as { query: string };
    // Pull the trace id off the active span (same source as recordLlmUsage) so
    // the session viewer can deep-link a row to its full Langfuse trace. NULL
    // when no real span is active (OTel not registered).
    const spanCtx = trace.getActiveSpan()?.spanContext();
    const traceId = spanCtx?.traceId && spanCtx.traceId !== "0".repeat(32) ? spanCtx.traceId : null;
    await db.insert(querySignal).values({
      toolKind: input.toolKind,
      toolName: input.toolName,
      queryText: redacted.query,
      mcpServerId: input.mcpServerId ?? null,
      mcpSessionId: input.mcpSessionId ?? null,
      apiKeyId: input.apiKeyId ?? null,
      traceId,
      collectionId: input.collectionId ?? null,
      hitCount: input.hitCount,
      topScore: input.topScore ?? null,
      groundedness: input.groundedness ?? null,
      retrieved: input.retrieved ?? null,
      result: input.result,
    });
  } catch (err) {
    log.error(
      {
        err: err instanceof Error ? err.message : String(err),
        toolKind: input.toolKind,
        toolName: input.toolName,
      },
      "failed to record query_signal",
    );
  }
}

// ---------------------------------------------------------------------------
// Weak-signal vocabulary — the single definition of "this query went badly",
// shared by the gap-mine job and Morgonbriefen's question facts so the
// thresholds can never drift between surfaces.
// ---------------------------------------------------------------------------

/** Best top-hit cosine below which a search counts as "weak" (heuristic). */
export const WEAK_TOP_SCORE = 0.3;
/** Groundedness below which an answer counts as poorly supported. */
export const WEAK_GROUNDEDNESS = 0.5;

export type SignalKind = "zero_hit" | "low_score" | "error" | "low_groundedness";

/** Which weak-signal kinds a row exhibits ([] = the query went fine). */
export function classifyWeakSignal(r: {
  result: "ok" | "error" | "redirected";
  hitCount: number;
  topScore: number | null;
  groundedness: number | null;
}): SignalKind[] {
  // A redirect is a routing correction, not a failed retrieval: the tool told
  // the model where the content actually lives (dataset tools). Its zero hit
  // count is by construction, so flagging it would mint phantom content gaps
  // ("innehållet saknas i dina källor" for a space that answers fine via SQL).
  if (r.result === "redirected") return [];
  const kinds: SignalKind[] = [];
  if (r.result === "error") kinds.push("error");
  if (r.hitCount === 0) kinds.push("zero_hit");
  if (r.topScore != null && r.topScore <= WEAK_TOP_SCORE) kinds.push("low_score");
  if (r.groundedness != null && r.groundedness <= WEAK_GROUNDEDNESS) kinds.push("low_groundedness");
  return kinds;
}

/** SQL predicate matching exactly the rows `classifyWeakSignal` flags. */
export function weakSignalCondition(): SQL {
  return and(
    ne(querySignal.result, "redirected"),
    or(
      eq(querySignal.result, "error"),
      eq(querySignal.hitCount, 0),
      and(isNotNull(querySignal.topScore), lte(querySignal.topScore, WEAK_TOP_SCORE)),
      and(isNotNull(querySignal.groundedness), lte(querySignal.groundedness, WEAK_GROUNDEDNESS)),
    ),
  )!;
}

// ---------------------------------------------------------------------------
// Morgonbriefen aggregates
// ---------------------------------------------------------------------------

export type WeakQueryRow = { id: string; text: string; kinds: SignalKind[] };

export type QueryWindowStats = { total: number; weak: WeakQueryRow[] };

/** Query volume + the most recent weak queries in `[since, now)`. */
export async function queryWindowStats(
  since: Date,
  opts: { weakLimit?: number } = {},
): Promise<QueryWindowStats> {
  const weakLimit = Math.min(Math.max(opts.weakLimit ?? 5, 1), 20);
  const [countRow, weakRows] = await Promise.all([
    db
      .select({ total: sql<number>`count(*)::int` })
      .from(querySignal)
      .where(gte(querySignal.ts, since)),
    db
      .select({
        id: querySignal.id,
        queryText: querySignal.queryText,
        result: querySignal.result,
        hitCount: querySignal.hitCount,
        topScore: querySignal.topScore,
        groundedness: querySignal.groundedness,
      })
      .from(querySignal)
      .where(and(gte(querySignal.ts, since), weakSignalCondition()))
      .orderBy(desc(querySignal.ts))
      .limit(weakLimit),
  ]);
  return {
    total: countRow[0]?.total ?? 0,
    weak: weakRows.map((r) => ({ id: r.id, text: r.queryText, kinds: classifyWeakSignal(r) })),
  };
}

export type TopQuestionRow = { text: string; count: number; weak: boolean };

/**
 * Most-asked query texts over the trailing `days`, grouped on the exact
 * (redacted) text. A question reads as weak when at least half of its
 * occurrences classify weak — one bad run shouldn't tar a popular question.
 */
export async function topQuestions(days: number, limit = 4): Promise<TopQuestionRow[]> {
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await db
    .select({
      text: querySignal.queryText,
      count: sql<number>`count(*)::int`,
      weakCount: sql<number>`(count(*) FILTER (WHERE ${weakSignalCondition()}))::int`,
    })
    .from(querySignal)
    .where(gte(querySignal.ts, since))
    .groupBy(querySignal.queryText)
    .orderBy(sql`count(*) DESC`)
    .limit(Math.min(Math.max(limit, 1), 10));
  return rows.map((r) => ({ text: r.text, count: r.count, weak: r.weakCount * 2 >= r.count }));
}

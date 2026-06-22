/**
 * Single entry point for writing a `query_signal` row.
 *
 * One row is recorded per knowledge-tool invocation (`search_knowledge`,
 * `overview`, `deep_research`, `file_workbench_qa`). It captures the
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
import { and, desc, eq, ilike, sql, type SQL } from "drizzle-orm";
import { trace } from "@opentelemetry/api";
import { db } from "@/lib/db/client";
import { querySignal } from "@/lib/db/schema";
import { redactAuditParams } from "@/lib/audit/redact";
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
  result: "ok" | "error";
};

export type QuerySignalRow = {
  id: string;
  ts: Date;
  toolKind: QuerySignalToolKind;
  toolName: string | null;
  queryText: string;
  collectionId: string | null;
  hitCount: number;
  topScore: number | null;
  groundedness: number | null;
  retrieved: RetrievedSource[] | null;
  result: "ok" | "error";
};

export type ListQuerySignalsOptions = {
  toolKind?: QuerySignalToolKind;
  /** Substring match on the (redacted) query text — backs deep-links from an Insikter gap into its questions. */
  q?: string;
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
  const where = filters.length > 0 ? and(...filters) : undefined;

  const items = await db
    .select({
      id: querySignal.id,
      ts: querySignal.ts,
      toolKind: querySignal.toolKind,
      toolName: querySignal.toolName,
      queryText: querySignal.queryText,
      collectionId: querySignal.collectionId,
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

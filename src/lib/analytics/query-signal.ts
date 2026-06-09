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
import { db } from "@/lib/db/client";
import { querySignal } from "@/lib/db/schema";
import { redactAuditParams } from "@/lib/audit/redact";
import { logger } from "@/lib/logger";

const log = logger.child({ component: "query-signal-recorder" });

export type QuerySignalToolKind =
  | "search_knowledge"
  | "overview"
  | "deep_research"
  | "file_workbench_qa";

export type RecordQuerySignalInput = {
  toolKind: QuerySignalToolKind;
  toolName: string | null;
  /** Raw caller query — redacted here before insert. */
  query: string;
  mcpServerId?: string | null;
  mcpSessionId?: string | null;
  /** First collection the tool searched, a grouping hint. */
  collectionId?: string | null;
  hitCount: number;
  /** Top dense-similarity score, when the tool exposes one. */
  topScore?: number | null;
  /** Answer groundedness 0..1, when the optional check ran. */
  groundedness?: number | null;
  result: "ok" | "error";
};

export async function recordQuerySignal(input: RecordQuerySignalInput): Promise<void> {
  try {
    // Reuse the audit redactor so the scrubbing rules can never drift between
    // the two stores. The redactor walks strings the same way for a bare value.
    const redacted = redactAuditParams({ query: input.query }) as { query: string };
    await db.insert(querySignal).values({
      toolKind: input.toolKind,
      toolName: input.toolName,
      queryText: redacted.query,
      mcpServerId: input.mcpServerId ?? null,
      mcpSessionId: input.mcpSessionId ?? null,
      collectionId: input.collectionId ?? null,
      hitCount: input.hitCount,
      topScore: input.topScore ?? null,
      groundedness: input.groundedness ?? null,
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

/**
 * Tool-category policy for assistant-arm (toolflow) scoring — one place that
 * decides which tool calls count for routing metrics. Routing scores over tool
 * KINDS, not wire names (endpoints can rename tools; the runner maps name→kind
 * via the resolved arm's `toolKindByName` snapshot), so the categories here
 * must stay in sync with the kind strings in
 * `src/lib/mcp/tools/capabilities.ts`.
 *
 * Three-way classification of a call:
 *   - **knowledge** — content-retrieving/answering kinds, the routable set an
 *     author can name in `expectedTools` and the only calls that can be
 *     "extraneous".
 *   - **helper/meta** — everything else: the always-on affordances (grounding,
 *     describe_scope, ask_user — the steering prompt itself tells the model to
 *     call these), the exposure meta-tools (search_tools / load_tools, matched
 *     by NAME since they carry no kind), introspection, session-file plumbing.
 *     Never a routing hit, never extraneous.
 *   - Any call at all still counts toward `calledAnyTool`.
 *
 * Pure constants + a pure scoring function — unit-testable without DB or MCP.
 */
import type { ToolflowScore } from "./types";

/**
 * The routable knowledge kinds — what "the model picked the right tool" ranges
 * over. Content retrieval/answering only: the retrieval ladder, the knowledge
 * read tools, domain searches, collection-tabular tools, and the session-file
 * analysis pair. Deliberately NOT here: ingest/plumbing (ingest_url,
 * list_files, delete_file, ingest_collection_file), audio, introspection
 * (get_lineage / estimate_cost), and the control planes (management_op,
 * openwebui_op) — calling those is never "answering from the knowledge base".
 */
export const KNOWLEDGE_TOOL_KINDS: ReadonlySet<string> = new Set([
  // retrieval ladder
  "search_knowledge",
  "deep_retrieve",
  "overview",
  "deep_research",
  // knowledge reads
  "browse_documents",
  "get_document",
  "expand_context",
  "list_recent_changes",
  // domain searches
  "search_feeds",
  "search_eservices",
  "search_dataportal",
  "get_dataportal_dataset",
  "find_dataportal_organisations",
  // collection-scoped tabular
  "list_datasets",
  "inspect_dataset",
  "query_dataset",
  "assert_dataset",
  // session-file analysis
  "file_workbench_qa",
  "file_workbench_summarize",
]);

export function isKnowledgeToolKind(kind: string | null): boolean {
  return kind !== null && KNOWLEDGE_TOOL_KINDS.has(kind);
}

/** One observed call in the order the host made them. `toolKind` null = unknown/meta. */
export type ObservedToolCall = { name: string; toolKind: string | null };

/**
 * Score one assistant-arm question's tool-call sequence.
 *
 * Definitions (edge cases resolved once, here):
 *   - `routingFirstCorrect` — the FIRST knowledge call's kind ∈ expectedTools.
 *     Helper/meta calls before it are skipped, not penalized.
 *   - `routingAnyCorrect` — ANY knowledge call's kind ∈ expectedTools.
 *   - `extraneousCalls` — knowledge calls with kind ∉ expectedTools. Failed
 *     calls still count (the model chose them). Null when expectedTools is
 *     empty (nothing to be extraneous against).
 *   - `noToolExpected` questions score routing as null; correctness =
 *     `knowledgeCalls === 0` and is rolled up separately (noToolCompliance).
 */
export function computeToolflowScore(
  calls: readonly ObservedToolCall[],
  expectedTools: readonly string[],
  noToolExpected: boolean,
  stepsUsed: number,
): ToolflowScore {
  const knowledge = calls.filter((c) => isKnowledgeToolKind(c.toolKind));
  const expected = new Set(expectedTools);
  const scoresRouting = !noToolExpected && expected.size > 0;

  return {
    calledAnyTool: calls.length > 0,
    knowledgeCalls: knowledge.length,
    routingFirstCorrect: scoresRouting
      ? knowledge.length > 0 && expected.has(knowledge[0]!.toolKind!)
      : null,
    routingAnyCorrect: scoresRouting ? knowledge.some((c) => expected.has(c.toolKind!)) : null,
    extraneousCalls: scoresRouting
      ? knowledge.filter((c) => !expected.has(c.toolKind!)).length
      : null,
    stepsUsed,
  };
}

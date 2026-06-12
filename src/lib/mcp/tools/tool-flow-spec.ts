/**
 * Static per-tool *call-flow* specs — the structure behind the "View flow"
 * preview on the MCP server detail page. Each spec is an ordered list of step
 * nodes that explains, conceptually, what a tool does when it is invoked: a
 * single-call tool is `request → execute → response`, while the multi-hop graphs
 * (`deep_retrieve`, `overview`) expand into their real internal phases.
 *
 * This file holds STRUCTURE only — ids, node types, loop edges, and message
 * KEYS. The human-readable step titles/descriptions are translated chrome and
 * live in the next-intl catalogs under `McpServers.toolFlow` (`stepTitle.*`,
 * `stepDesc.*`, `loop.*`); the dialog resolves them. The titles are derived from
 * `id` (e.g. `stepTitle.analyze`); descriptions key off `descKey`.
 *
 * This is a PREVIEW: the steps are derived from the graphs in
 * `src/lib/llm/graphs/**`, not from a recorded call. The shape is deliberately
 * forward-compatible with the long-term goal of replaying real calls — a future
 * runtime overlay keyed by `FlowStepSpec.id` (`{ status, input, output }`) can
 * decorate these nodes without reshaping them, so keep `id` + `type` stable.
 */

export type FlowNodeType = "request" | "process" | "decision" | "loop" | "response";

export type FlowStepSpec = {
  /** Stable key — drives the title (`stepTitle.<id>`) and a future per-call overlay. */
  id: string;
  type: FlowNodeType;
  /** Message key under `McpServers.toolFlow.stepDesc.*`. */
  descKey: string;
  /** When set, this step can loop back to the step with this id (e.g. grade → retrieve). */
  loopBackTo?: string;
  /** Message key under `McpServers.toolFlow.loop.*` for the loop-edge label. */
  loopKey?: string;
};

export type ToolFlowSpec = { steps: FlowStepSpec[] };

/** A `request → execute → response` flow with a per-kind `execute` description key. */
function simpleFlow(executeDescKey: string): ToolFlowSpec {
  return {
    steps: [
      { id: "request", type: "request", descKey: "simple.request" },
      { id: "execute", type: "process", descKey: executeDescKey },
      { id: "response", type: "response", descKey: "simple.response" },
    ],
  };
}

/** Fallback for any kind without an explicit spec (meta-tools, ask_user, file-workbench, …). */
const GENERIC_FLOW: ToolFlowSpec = simpleFlow("execute.generic");

export const TOOL_FLOW_SPECS: Record<string, ToolFlowSpec> = {
  // ---- Multi-hop graphs -------------------------------------------------
  // Source: src/lib/llm/graphs/deep-retrieve.ts
  deep_retrieve: {
    steps: [
      { id: "request", type: "request", descKey: "dr.request" },
      { id: "analyze", type: "process", descKey: "dr.analyze" },
      { id: "retrieve", type: "process", descKey: "dr.retrieve" },
      {
        id: "grade",
        type: "decision",
        descKey: "dr.grade",
        loopBackTo: "retrieve",
        loopKey: "dr.grade",
      },
      { id: "assemble", type: "process", descKey: "dr.assemble" },
      { id: "response", type: "response", descKey: "dr.response" },
    ],
  },
  // Source: src/lib/llm/graphs/overview.ts
  overview: {
    steps: [
      { id: "request", type: "request", descKey: "ov.request" },
      { id: "retrieve", type: "process", descKey: "ov.retrieve" },
      { id: "map", type: "process", descKey: "ov.map" },
      { id: "reduce", type: "process", descKey: "ov.reduce" },
      { id: "response", type: "response", descKey: "ov.response" },
    ],
  },
  // Source: src/lib/llm/graphs/deep-research.ts
  deep_research: {
    steps: [
      { id: "request", type: "request", descKey: "dres.request" },
      { id: "plan", type: "process", descKey: "dres.plan" },
      { id: "investigate", type: "process", descKey: "dres.investigate" },
      { id: "synthesize", type: "process", descKey: "dres.synthesize" },
      { id: "response", type: "response", descKey: "dres.response" },
    ],
  },

  // ---- Single-call knowledge tools -------------------------------------
  search_knowledge: simpleFlow("execute.search_knowledge"),
  search_eservices: simpleFlow("execute.search_eservices"),
  grounding: simpleFlow("execute.grounding"),
  browse_documents: simpleFlow("execute.browse_documents"),
  get_document: simpleFlow("execute.get_document"),
  get_lineage: simpleFlow("execute.get_lineage"),
  estimate_cost: simpleFlow("execute.estimate_cost"),
  expand_context: simpleFlow("execute.expand_context"),
  list_recent_changes: simpleFlow("execute.list_recent_changes"),
  describe_scope: simpleFlow("execute.describe_scope"),
  search_feeds: simpleFlow("execute.search_feeds"),
  search_dataportal: simpleFlow("execute.search_dataportal"),
  get_dataportal_dataset: simpleFlow("execute.get_dataportal_dataset"),
  find_dataportal_organisations: simpleFlow("execute.find_dataportal_organisations"),

  // ---- File-workbench tools --------------------------------------------
  // qa + summarize are LangGraph graphs; the rest are single-call.
  // Source: src/lib/llm/graphs/qa.ts
  file_workbench_qa: {
    steps: [
      { id: "request", type: "request", descKey: "qa.request" },
      { id: "embed", type: "process", descKey: "qa.embed" },
      { id: "retrieve", type: "process", descKey: "qa.retrieve" },
      { id: "synthesize", type: "process", descKey: "qa.synthesize" },
      { id: "response", type: "response", descKey: "qa.response" },
    ],
  },
  // Source: src/lib/llm/graphs/summarize.ts
  file_workbench_summarize: {
    steps: [
      { id: "request", type: "request", descKey: "sum.request" },
      { id: "load", type: "process", descKey: "sum.load" },
      { id: "map", type: "process", descKey: "sum.map" },
      { id: "reduce", type: "process", descKey: "sum.reduce" },
      { id: "response", type: "response", descKey: "sum.response" },
    ],
  },
  ingest_url: simpleFlow("execute.ingest_url"),
  audio_transcribe: simpleFlow("execute.audio_transcribe"),
  audio_get_transcript: simpleFlow("execute.audio_get_transcript"),
  audio_transcription_status: simpleFlow("execute.audio_transcription_status"),
  audio_metadata: simpleFlow("execute.audio_metadata"),
  list_files: simpleFlow("execute.list_files"),
  delete_file: simpleFlow("execute.delete_file"),
  file_workbench_inspect_table: simpleFlow("execute.file_workbench_inspect_table"),
  file_workbench_query_table: simpleFlow("execute.file_workbench_query_table"),
  file_workbench_assert_table: simpleFlow("execute.file_workbench_assert_table"),
};

/** The flow spec for a tool kind, falling back to the generic 3-node flow. */
export function flowSpecForKind(kind: string): ToolFlowSpec {
  return TOOL_FLOW_SPECS[kind] ?? GENERIC_FLOW;
}

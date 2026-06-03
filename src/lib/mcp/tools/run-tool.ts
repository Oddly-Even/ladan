/**
 * Tool-kind dispatcher used by the operator playground action.
 *
 * Why this exists separately from `buildSearchKnowledgeTool`: the latter
 * wires a kind into an `McpServer` instance (the live `/mcp/{slug}`
 * endpoint). The playground needs to invoke the SAME work — same params
 * parsing, same response formatting — without spinning up an MCP transport.
 *
 * Adding a new tool kind is two steps:
 *   1. Implement the kind-specific tool (its config schema, input schema,
 *      service entry point, response formatter).
 *   2. Add a `case` to `runTool` that parses + dispatches.
 *
 * The MCP wrapper (`buildXxxTool.register`) and this dispatcher should both
 * call the same shared formatter so wire output stays in sync.
 */
import { searchKnowledge, type SearchDeps, type SearchHit } from "@/lib/mcp/search-service";
import {
  formatSearchKnowledgeResponse,
  resolveSearchParams,
  SEARCH_KNOWLEDGE_KIND,
  SearchKnowledgeConfigSchema,
  SearchKnowledgeInputSchema,
} from "./search-knowledge";

export type ToolRunResult = {
  kind: typeof SEARCH_KNOWLEDGE_KIND;
  hits: SearchHit[];
  /** Exact bytes the MCP wire would return — what the LLM consumes. */
  llmView: string;
};

export type RunToolInput = {
  kind: string;
  /**
   * Already-validated tool config (e.g. `{ collectionIds: [...] }` for
   * `search_knowledge`). Re-parsed here defensively — cheap, and the
   * trust boundary between "DB-stored value" and "live invocation" is
   * worth a sanity check.
   */
  config: unknown;
  params: Record<string, unknown>;
};

export async function runTool(
  input: RunToolInput,
  /**
   * Optional dependency injection (deterministic embedder, faked
   * provider credential lookup, …). Tests pass this; production callers
   * omit it and `searchKnowledge` uses the real OpenAI-compatible embedder.
   */
  searchDeps?: SearchDeps,
): Promise<ToolRunResult> {
  switch (input.kind) {
    case SEARCH_KNOWLEDGE_KIND: {
      const config = SearchKnowledgeConfigSchema.parse(input.config);
      const params = SearchKnowledgeInputSchema.parse(input.params);
      const { topK, expand, types, sort, dateFrom, dateTo } = resolveSearchParams(params, config);
      const hits = await searchKnowledge(
        {
          collectionIds: config.collectionIds,
          query: params.query,
          topK,
          expand,
          types,
          sort,
          dateFrom,
          dateTo,
        },
        searchDeps,
      );
      const llmView = JSON.stringify(formatSearchKnowledgeResponse(hits));
      return { kind: SEARCH_KNOWLEDGE_KIND, hits, llmView };
    }
    default:
      throw new Error(`tool kind "${input.kind}" is not yet supported in the playground`);
  }
}

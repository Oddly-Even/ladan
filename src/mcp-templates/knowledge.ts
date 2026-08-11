/**
 * Standard "Knowledge search" template — the template-backed equivalent of
 * the original single-tool `search_knowledge` MCP. Operators pick the
 * Collections they want to expose and get a working MCP endpoint.
 *
 * Adding `get_document` / `list_sources` here is straightforward once the
 * corresponding tool kinds are registered in `TOOL_KIND_BUILDERS`.
 */
import { defineMcpTemplate } from "@/lib/mcp/templates";
import type { TemplateToolDef } from "@/lib/mcp/templates/types";
import { AUTHORITY_TIERS, type AuthorityTier } from "@/lib/authority/tiers";
import { fileToolDefs } from "@/mcp-templates/shared/file-tools";
import { collectionFilesProvider } from "@/lib/dcat/files/collection-files";

export default defineMcpTemplate({
  id: "knowledge",
  name: "Knowledge search",
  description: "Standard semantic search over a set of Collections. Exposes search_knowledge.",
  tags: [{ key: "template:knowledge", label: "Knowledge search", kind: "system" }],
  parameters: {
    collections: {
      type: "collection_list",
      label: "Collections",
      description: "Collections this server searches over.",
      required: true,
      minItems: 1,
    },
    result_ui: {
      type: "boolean",
      label: "Interactive result cards",
      description:
        "Attach an MCP App that renders results as clickable cards in hosts that support MCP Apps. Other hosts are unaffected.",
      defaultValue: false,
    },
    rerank_model_id: {
      type: "rerank_model_single",
      label: "Rerank model",
      description:
        "Optional reranker for search_knowledge's precise mode. When set, precise-mode results are reordered by relevance. Leave empty for plain dense ranking.",
      required: false,
    },
    authority_floor: {
      type: "string",
      label: "Authority floor",
      description:
        "Minimum provenance tier this grant may read (Biba 'no read down'). One of: unverified, draft, reviewed, approved, contractual_or_legal. Leave empty for no floor. Callers may raise it per query but never go below it.",
      pattern: "^(unverified|draft|reviewed|approved|contractual_or_legal)$",
      required: false,
    },
    no_mix: {
      type: "boolean",
      label: "No mixed-tier answers",
      description:
        "When on, a result set that spans tiers is collapsed to its highest tier present (lower-tier hits dropped). Off by default: keep every hit above the floor and report the effective integrity (low-water-mark) instead.",
      defaultValue: false,
    },
    enable_deep_retrieve: {
      type: "boolean",
      label: "Expose deep_retrieve",
      description:
        "Add a multi-hop deep_retrieve tool (retrieve → grade → refine loop) alongside search_knowledge, for hard or broad questions. Requires a judge model below.",
      defaultValue: false,
    },
    judge_model_id: {
      type: "completion_model_single",
      label: "Judge model",
      description:
        "Completion model that plans queries and grades passage relevance inside the deep_retrieve loop. Required when deep_retrieve is enabled.",
      required: false,
      dependsOn: "enable_deep_retrieve",
    },
    deep_retrieve_rerank_model_id: {
      type: "rerank_model_single",
      label: "Rerank model",
      description:
        "Optional reranker for the deep_retrieve candidate pool. When set, the final candidates are reordered by relevance. Leave empty for plain dense ranking.",
      required: false,
      dependsOn: "enable_deep_retrieve",
    },
    enable_overview: {
      type: "boolean",
      label: "Expose overview",
      description:
        "Add an overview tool that synthesizes a concise, cited 'lägesbild' across many sources for 'give me the overall picture of X' questions — a finished prose answer, not passages. Reads and summarizes multiple sources per call (slower / more costly), so it is opt-in. Requires a synthesis model below.",
      defaultValue: false,
    },
    overview_model_id: {
      type: "completion_model_single",
      label: "Synthesis model",
      description:
        "Completion model that summarizes each source and writes the final cited overview. Required when overview is enabled.",
      required: false,
      dependsOn: "enable_overview",
    },
    overview_rerank_model_id: {
      type: "rerank_model_single",
      label: "Rerank model",
      description:
        "Optional reranker for the overview's retrieved source pool. When set, the most relevant sources are selected before synthesis. Leave empty for plain dense ranking.",
      required: false,
      dependsOn: "enable_overview",
    },
    overview_groundedness_model_id: {
      type: "completion_model_single",
      label: "Groundedness model",
      description:
        "Optional completion model that scores each overview answer 0..1 for how well its claims are supported by the cited sources, flagging unsupported claims and contradictions. Adds one LLM call per answer. Leave empty to skip the check.",
      required: false,
      dependsOn: "enable_overview",
    },
    enable_deep_research: {
      type: "boolean",
      label: "Expose research",
      description:
        "Add a research tool that writes a structured, cited report: it plans sub-questions, runs a deep_retrieve loop for each, and synthesizes the evidence into multi-section prose with [n] citations. The deepest and most costly strategy (several multi-hop retrievals plus synthesis), so it is opt-in. Requires a model below.",
      defaultValue: false,
    },
    research_model_id: {
      type: "completion_model_single",
      label: "Research model",
      description:
        "Completion model used to plan sub-questions, judge relevance in each deep_retrieve loop, and write the final cited report. Required when research is enabled.",
      required: false,
      dependsOn: "enable_deep_research",
    },
    research_groundedness_model_id: {
      type: "completion_model_single",
      label: "Groundedness model",
      description:
        "Optional completion model that scores each research report 0..1 for how well its claims are supported by the cited sources, flagging unsupported claims and contradictions. Adds one LLM call per report. Leave empty to skip the check.",
      required: false,
      dependsOn: "enable_deep_research",
    },
    enable_recent_changes: {
      type: "boolean",
      label: "Expose list_recent_changes",
      description:
        "Add a list_recent_changes tool — the omvärldsbevakning 'what's new' feed. Lists documents recently added or changed across this server's collections, ordered by change time (no query, no model). Useful for monitoring crawled sources for new or updated content.",
      defaultValue: false,
    },
    enable_file_upload: {
      type: "boolean",
      label: "Accept file uploads",
      description:
        "Let callers upload ad-hoc files into a chat session (ingest_urls) and ask about them with qa/summarize (prose) or inspect_table/query_table (uploaded csv/xlsx), blended with this server's collections. Requires the two models below.",
      defaultValue: false,
    },
    // Derived, never picked: uploaded files are indexed with the same embedding
    // model the server's collections share (resolved at save). Hidden from the
    // form via `deriveFromCollections`; `collections` is required so it always
    // resolves.
    file_embedding_model_id: {
      type: "embedding_model_single",
      label: "Uploaded-file embedding model",
      description: "Derived from the server's collections.",
      required: false,
      dependsOn: "enable_file_upload",
      deriveFromCollections: "collections",
    },
    file_completion_model_id: {
      type: "completion_model_single",
      label: "Uploaded-file chat model",
      description: "Completion model used for qa and summarize over uploaded files.",
      required: false,
      dependsOn: "enable_file_upload",
    },
    file_groundedness_model_id: {
      type: "completion_model_single",
      label: "Groundedness model",
      description:
        "Optional completion model that scores qa answers over uploaded files 0..1 for how well their claims are supported by the cited passages. Adds one LLM call per answer. Leave empty to skip the check.",
      required: false,
      dependsOn: "enable_file_upload",
    },
    enable_feed_search: {
      type: "boolean",
      label: "Expose search_feeds",
      description:
        "Add a search_feeds tool for RSS/Atom feed entries: topical search plus a recency listing (latest first), with publish-date and category filters and structured per-entry records. Use when the Collection holds feed sources.",
      defaultValue: false,
    },
    enable_browse_documents: {
      type: "boolean",
      label: "Expose browse_documents",
      description:
        "Add a browse_documents tool that enumerates, counts, and pages through documents by metadata (full-text term, title substring, date range, type) — answering 'list all documents about X' and 'how many documents mention Y', which ranked search can't. SQL over the document set, no model required.",
      defaultValue: false,
    },
    enable_get_document: {
      type: "boolean",
      label: "Expose get_document",
      description:
        "Add a get_document tool that returns one document's full text by exact id or URL. Pairs with browse_documents (and search_knowledge) so the model can read a whole document after locating it. No model required.",
      defaultValue: false,
    },
    enable_get_lineage: {
      type: "boolean",
      label: "Expose get_lineage",
      description:
        "Add a get_lineage tool that traces a search hit or document back to its origin — owning document (with content hash and index timestamps), collection, data source, crawl configuration, the crawl run that last saw it, and the recent per-URL fetch history. The provenance/trust companion to search: 'where does this information come from and how fresh is it?'. Exact lookup, no model required.",
      defaultValue: false,
    },
    enable_expand_context: {
      type: "boolean",
      label: "Expose expand_context",
      description:
        "Add an expand_context tool that returns the chunks neighboring a search hit (by chunk id or citation URI), in document order — so the model can verify a quote and read the surrounding context without searching again. Pairs with search_knowledge's precise mode. No model required.",
      defaultValue: false,
    },
    enable_tabular: {
      type: "boolean",
      label: "Expose dataset tools",
      description:
        "Add the dataset tools (list_datasets, inspect_dataset, query_dataset, assert_dataset) for tabular files (csv/xlsx) in this server's collections — the model discovers tables, inspects their schema, and runs sandboxed DuckDB SQL against them. Tabular files never appear in text search; these tools are how structured data is reached. No model required.",
      defaultValue: false,
    },
    enable_estimate_cost: {
      type: "boolean",
      label: "Expose estimate_cost",
      description:
        "Add an estimate_cost tool that prices one call to a retrieval/synthesis tool (search_knowledge, deep_retrieve, overview, research, qa) from this deployment's own usage history — so the model can pick the cheapest strategy that answers the question instead of recursing into the most expensive one blind. Read-only, no model required.",
      defaultValue: false,
    },
    enable_file_ingest: {
      type: "boolean",
      label: "Expose ingest_documents",
      description:
        "Add an ingest_documents tool that DURABLY adds files to this server's collection from URLs (e.g. signed host URLs for attached files) — fetched server-side, stored, and indexed so they become searchable via search_knowledge. Unlike the ephemeral file uploads above (ingest_urls, session-scoped qa), these files are added to the knowledge base permanently. No model required.",
      defaultValue: false,
    },
    groundedness_sample_percent: {
      type: "number",
      label: "Groundedness sampling (%)",
      description:
        "When a groundedness model is configured (overview, research, or uploaded-file qa), score only this percentage of answers, to cap the extra LLM cost. 100 scores every answer; 20 scores one in five. No effect unless a groundedness model is set.",
      required: false,
      defaultValue: 100,
      min: 0,
      max: 100,
      presets: [0, 20, 40, 60, 80, 100],
    },
  },
  setup: {
    kind: "parameter_form",
  },
  // Not the default exposure (flat), but when a client connects with
  // `?tools=discovery` the primary tools stay visible up front — a model that
  // never finds search_knowledge concludes the server knows nothing. Pins of
  // tools a given server doesn't materialize are harmless.
  discoveryConfig: {
    enabled: false,
    pinned: ["search_knowledge", "what_i_can_help_with", "get_chat_grounding"],
  },
  files: collectionFilesProvider("collections"),
  materialize(params) {
    const collections = (params.collections as string[]) ?? [];
    const asModelId = (value: unknown): string | undefined =>
      typeof value === "string" && value.length > 0 ? value : undefined;
    // Rerank is per-tool: search_knowledge and deep_retrieve each carry their
    // own optional reranker so each tool's settings stay self-contained.
    const searchRerankModelId = asModelId(params.rerank_model_id);
    // Provenance floor — validated against the ladder; an empty/invalid value
    // means "no floor". The caller may raise it per query (see resolveSearchParams).
    const authorityFloor =
      typeof params.authority_floor === "string" &&
      (AUTHORITY_TIERS as readonly string[]).includes(params.authority_floor)
        ? (params.authority_floor as AuthorityTier)
        : undefined;
    const deepRerankModelId = asModelId(params.deep_retrieve_rerank_model_id);
    const overviewRerankModelId = asModelId(params.overview_rerank_model_id);
    const overviewGroundednessModelId = asModelId(params.overview_groundedness_model_id);
    const researchGroundednessModelId = asModelId(params.research_groundedness_model_id);
    // Server-wide groundedness sampling. A percentage (operator-facing) becomes a
    // 0..1 rate; only carried when below 100 (100 = score every answer = default).
    const groundednessPct =
      typeof params.groundedness_sample_percent === "number"
        ? params.groundedness_sample_percent
        : 100;
    const groundednessSampleRate =
      groundednessPct < 100 ? Math.max(0, groundednessPct) / 100 : undefined;
    const tools: TemplateToolDef[] = [
      {
        kind: "search_knowledge",
        collections,
        resultUi: params.result_ui === true,
        ...(searchRerankModelId ? { rerankModelId: searchRerankModelId } : {}),
        ...(authorityFloor ? { authorityFloor } : {}),
        ...(params.no_mix === true ? { noMix: true } : {}),
        descriptionOverride: { enabled: true, helperGeneration: true },
      },
      // Always emitted, like search_knowledge: the self-description ("what can
      // you help with?") is the discovery front door — see tools/describe-scope.ts.
      {
        kind: "describe_scope",
        collections,
        descriptionOverride: { enabled: true, helperGeneration: true },
      },
    ];
    if (params.enable_deep_retrieve === true) {
      const judgeModelId = typeof params.judge_model_id === "string" ? params.judge_model_id : "";
      if (!judgeModelId) {
        throw new Error("enable_deep_retrieve requires a judge model (judge_model_id)");
      }
      tools.push({
        kind: "deep_retrieve",
        collections,
        completionModelId: judgeModelId,
        ...(deepRerankModelId ? { rerankModelId: deepRerankModelId } : {}),
        descriptionOverride: { enabled: true, helperGeneration: true },
      });
    }
    if (params.enable_overview === true) {
      const overviewModelId =
        typeof params.overview_model_id === "string" ? params.overview_model_id : "";
      if (!overviewModelId) {
        throw new Error("enable_overview requires a synthesis model (overview_model_id)");
      }
      tools.push({
        kind: "overview",
        collections,
        completionModelId: overviewModelId,
        ...(overviewRerankModelId ? { rerankModelId: overviewRerankModelId } : {}),
        ...(overviewGroundednessModelId
          ? { groundednessModelId: overviewGroundednessModelId }
          : {}),
        ...(groundednessSampleRate !== undefined ? { groundednessSampleRate } : {}),
        descriptionOverride: { enabled: true, helperGeneration: true },
      });
    }
    if (params.enable_deep_research === true) {
      const researchModelId =
        typeof params.research_model_id === "string" ? params.research_model_id : "";
      if (!researchModelId) {
        throw new Error("enable_deep_research requires a research model (research_model_id)");
      }
      tools.push({
        kind: "deep_research",
        collections,
        completionModelId: researchModelId,
        ...(researchGroundednessModelId
          ? { groundednessModelId: researchGroundednessModelId }
          : {}),
        ...(groundednessSampleRate !== undefined ? { groundednessSampleRate } : {}),
        descriptionOverride: { enabled: true, helperGeneration: true },
      });
    }
    if (params.enable_recent_changes === true) {
      tools.push({
        kind: "list_recent_changes",
        collections,
        descriptionOverride: { enabled: true, helperGeneration: true },
      });
    }
    // Always-on disambiguation primitive — content-free, read-only,
    // REST-excluded; degrades to card/text where elicitation isn't available.
    tools.push({
      kind: "ask_user",
      descriptionOverride: { enabled: true, helperGeneration: true },
    });
    if (params.enable_file_upload === true) {
      // The embedding model is derived from the collections at save time
      // (`deriveFromCollections`); the operator only picks the chat model.
      const fileEmbeddingModelId = asModelId(params.file_embedding_model_id);
      const fileCompletionModelId = asModelId(params.file_completion_model_id);
      const fileGroundednessModelId = asModelId(params.file_groundedness_model_id);
      if (!fileEmbeddingModelId || !fileCompletionModelId) {
        throw new Error(
          "enable_file_upload requires collections (for the embedding model) and a chat model (file_completion_model_id)",
        );
      }
      // Pin this server's collections so qa blends them with uploaded files.
      // `tabular` adds inspect_table/query_table/assert_table so an uploaded
      // csv/xlsx is queryable too — qa/summarize refuse tabular files, so
      // without it a dropped spreadsheet ingests but can't be read.
      tools.push(
        ...fileToolDefs({
          consumers: ["ingest", "list", "delete", "qa", "summarize", "tabular"],
          embeddingModelId: fileEmbeddingModelId,
          completionModelId: fileCompletionModelId,
          ...(fileGroundednessModelId ? { groundednessModelId: fileGroundednessModelId } : {}),
          ...(groundednessSampleRate !== undefined ? { groundednessSampleRate } : {}),
          pinnedCollectionIds: collections,
          descriptionOverride: { enabled: true, helperGeneration: true },
        }),
      );
    }
    if (params.enable_feed_search === true) {
      tools.push({
        kind: "search_feeds",
        collections,
        descriptionOverride: { enabled: true, helperGeneration: true },
      });
    }
    if (params.enable_browse_documents === true) {
      tools.push({
        kind: "browse_documents",
        collections,
        descriptionOverride: { enabled: true, helperGeneration: true },
      });
    }
    if (params.enable_get_document === true) {
      tools.push({
        kind: "get_document",
        collections,
        descriptionOverride: { enabled: true, helperGeneration: true },
      });
    }
    if (params.enable_get_lineage === true) {
      tools.push({
        kind: "get_lineage",
        collections,
        descriptionOverride: { enabled: true, helperGeneration: true },
      });
    }
    if (params.enable_expand_context === true) {
      tools.push({
        kind: "expand_context",
        collections,
        descriptionOverride: { enabled: true, helperGeneration: true },
      });
    }
    if (params.enable_tabular === true) {
      const tabularKinds = [
        "list_datasets",
        "inspect_dataset",
        "query_dataset",
        "assert_dataset",
      ] as const;
      for (const kind of tabularKinds) {
        tools.push({
          kind,
          collections,
          descriptionOverride: { enabled: true, helperGeneration: true },
        });
      }
    }
    if (params.enable_estimate_cost === true) {
      tools.push({
        kind: "estimate_cost",
        descriptionOverride: { enabled: true, helperGeneration: true },
      });
    }
    if (params.enable_file_ingest === true) {
      tools.push({
        kind: "ingest_collection_file",
        collections,
        descriptionOverride: { enabled: true, helperGeneration: true },
      });
    }
    return tools;
  },
});

/**
 * `file-workbench` template — chat-driven file uploads + (in later phases)
 * qa, summarize, list_files, delete_file. Operators pin optional Collections
 * to blend into Q&A answers; the LLM uploads files ad-hoc via REST and
 * references them by file_id.
 *
 * Phase 1 ships only `upload_file` (the instructions tool). Phases 2-4 add
 * the qa, summarize, list/delete tool kinds via LangGraph graphs.
 *
 * **Why a separate template (not extending `knowledge`):** file-workbench
 * has different parameters (LLM model + credential), different storage
 * semantics (ephemeral, session-scoped), and a different tool surface. See
 * memory: project-file-workbench-template + project-mcp-session-header.
 */
import { defineMcpTemplate } from "@/lib/mcp/templates";

const STATIC_TOOL_DESCRIPTION = { enabled: false, helperGeneration: false } as const;

export default defineMcpTemplate({
  id: "file-workbench",
  name: "File workbench",
  description:
    "Ad-hoc file uploads with qa/summarize and optional pinned Collections. " +
    "Two integration shapes: " +
    "(1) **MCP-protocol path** — the LLM calls `ingest_urls(urls)` with one or more URLs the host minted (Claude Workspace, Cursor, any spec-compliant host). " +
    "(2) **Service-to-service path** — hosts without file storage POST bytes to `/api/files` and persist the returned `url`; pass those URLs to the LLM later; `ingest_urls` short-circuits since they're our own URLs. " +
    "Optional `Mcp-Session-Id` header on upload chooses session-scoped (ephemeral, TTL) vs host-scoped (permanent, accessible across sessions).",
  tags: [{ key: "template:file-workbench", label: "File workbench", kind: "system" }],
  parameters: {
    pinned_collections: {
      type: "collection_list",
      label: "Pinned collections",
      description:
        "Optional collections to blend into Q&A alongside uploaded files. Must share the embedding model below.",
      required: false,
    },
    embedding_model_id: {
      type: "embedding_model_single",
      label: "Embedding model",
      description:
        "Registered embedding model used for uploaded files. Must match every pinned collection's embedding model.",
      required: true,
    },
    completion_model_id: {
      type: "completion_model_single",
      label: "Chat model",
      description: "Registered completion model used for qa and summarize.",
      required: true,
    },
    file_ttl_hours: {
      type: "number",
      label: "File TTL (hours)",
      description: "How long uploaded files live before automatic cleanup.",
      required: false,
      defaultValue: 24,
      min: 1,
      max: 24 * 30,
    },
    max_files_per_session: {
      type: "number",
      label: "Max concurrent files per chat session",
      description: "Soft cap; the REST endpoint returns HTTP 429 when reached.",
      required: false,
      defaultValue: 20,
      min: 1,
      max: 200,
    },
    skip_session_check: {
      type: "boolean",
      label: "Skip session check (unsafe)",
      description:
        "For MCP clients that cannot send a stable session header. Files become host-scoped and permanent; TTL and per-session cap are ignored.",
      defaultValue: false,
    },
  },
  setup: {
    kind: "parameter_form",
  },
  materialize(params) {
    // After parameter resolution, `pinned_collections` is an array of
    // resolved Collection UUIDs (the resolver turns slugs into ids).
    const pinnedCollectionIds = Array.isArray(params.pinned_collections)
      ? (params.pinned_collections as string[])
      : [];
    const embedding_model_id =
      typeof params.embedding_model_id === "string" ? params.embedding_model_id : "";
    const completion_model_id =
      typeof params.completion_model_id === "string" ? params.completion_model_id : "";
    const skipSessionCheck = params.skip_session_check === true;

    return [
      {
        kind: "file_workbench_ingest_url",
        name: "ingest_urls",
        skipSessionCheck,
        descriptionOverride: STATIC_TOOL_DESCRIPTION,
      },
      {
        kind: "file_workbench_list_files",
        name: "list_files",
        skipSessionCheck,
        descriptionOverride: STATIC_TOOL_DESCRIPTION,
      },
      {
        kind: "file_workbench_delete_file",
        name: "delete_file",
        skipSessionCheck,
        descriptionOverride: STATIC_TOOL_DESCRIPTION,
      },
      {
        kind: "file_workbench_qa",
        name: "qa",
        pinnedCollectionIds,
        embeddingModelId: embedding_model_id,
        completionModelId: completion_model_id,
        skipSessionCheck,
        descriptionOverride: STATIC_TOOL_DESCRIPTION,
      },
      {
        kind: "file_workbench_summarize",
        name: "summarize",
        completionModelId: completion_model_id,
        skipSessionCheck,
        descriptionOverride: STATIC_TOOL_DESCRIPTION,
      },
      {
        kind: "file_workbench_inspect_table",
        name: "inspect_table",
        skipSessionCheck,
        descriptionOverride: STATIC_TOOL_DESCRIPTION,
      },
      {
        kind: "file_workbench_query_table",
        name: "query_table",
        skipSessionCheck,
        descriptionOverride: STATIC_TOOL_DESCRIPTION,
      },
    ];
  },
});

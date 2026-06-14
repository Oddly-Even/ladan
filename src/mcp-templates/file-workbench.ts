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
import { fileToolDefs } from "@/mcp-templates/shared/file-tools";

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
      label: "Extra collections",
      description:
        "Optional standing collections this endpoint also searches, alongside uploaded files. Their embedding model is used for uploaded files too. An API-key grant can further narrow which of these a given integration reaches.",
      required: false,
    },
    // Locked on: file upload IS this template. Declared as a parameter (not just
    // a badge) so it presents identically to knowledge's switchable toggle, with
    // the file settings nested beneath it. `materialize` always emits the file
    // tools regardless of this flag.
    enable_file_upload: {
      type: "boolean",
      label: "Accept file uploads",
      description:
        "Callers ingest files into a chat session and ask about them with qa/summarize. Always on for this template.",
      defaultValue: true,
      locked: true,
    },
    embedding_model_id: {
      type: "embedding_model_single",
      label: "Embedding model",
      description:
        "Registered embedding model used for uploaded files. When you pin collections it is taken from them automatically.",
      required: true,
      dependsOn: "enable_file_upload",
      deriveFromCollections: "pinned_collections",
    },
    completion_model_id: {
      type: "completion_model_single",
      label: "Chat model",
      description: "Registered completion model used for qa and summarize.",
      required: true,
      dependsOn: "enable_file_upload",
    },
    groundedness_model_id: {
      type: "completion_model_single",
      label: "Groundedness model",
      description:
        "Optional completion model that scores qa answers 0..1 for how well their claims are supported by the cited passages, flagging unsupported claims and contradictions. Adds one LLM call per answer. Leave empty to skip the check.",
      required: false,
      dependsOn: "enable_file_upload",
    },
    groundedness_sample_percent: {
      type: "number",
      label: "Groundedness sampling (%)",
      description:
        "When a groundedness model is set, score only this percentage of qa answers, to cap the extra LLM cost. 100 scores every answer; 20 scores one in five.",
      required: false,
      defaultValue: 100,
      min: 0,
      max: 100,
      presets: [0, 20, 40, 60, 80, 100],
      dependsOn: "enable_file_upload",
    },
    file_ttl_hours: {
      type: "number",
      label: "File TTL (hours)",
      description: "How long uploaded files live before automatic cleanup.",
      required: false,
      defaultValue: 24,
      min: 1,
      max: 24 * 30,
      dependsOn: "enable_file_upload",
    },
    max_files_per_session: {
      type: "number",
      label: "Max concurrent files per chat session",
      description: "Soft cap; the REST endpoint returns HTTP 429 when reached.",
      required: false,
      defaultValue: 20,
      min: 1,
      max: 200,
      dependsOn: "enable_file_upload",
    },
    skip_session_check: {
      type: "boolean",
      label: "Skip session check (unsafe)",
      description:
        "For MCP clients that cannot send a stable session header. Files become host-scoped and permanent; TTL and per-session cap are ignored.",
      defaultValue: false,
      dependsOn: "enable_file_upload",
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
    const groundedness_model_id =
      typeof params.groundedness_model_id === "string" && params.groundedness_model_id.length > 0
        ? params.groundedness_model_id
        : undefined;
    const groundednessPct =
      typeof params.groundedness_sample_percent === "number"
        ? params.groundedness_sample_percent
        : 100;
    const groundednessSampleRate =
      groundednessPct < 100 ? Math.max(0, groundednessPct) / 100 : undefined;
    const skipSessionCheck = params.skip_session_check === true;
    const fileTtlHours = typeof params.file_ttl_hours === "number" ? params.file_ttl_hours : 24;
    const maxFilesPerSession =
      typeof params.max_files_per_session === "number" ? params.max_files_per_session : 20;

    return [
      ...fileToolDefs({
        consumers: ["ingest", "list", "delete", "qa", "summarize", "tabular"],
        embeddingModelId: embedding_model_id,
        completionModelId: completion_model_id,
        ...(groundedness_model_id ? { groundednessModelId: groundedness_model_id } : {}),
        ...(groundednessSampleRate !== undefined ? { groundednessSampleRate } : {}),
        pinnedCollectionIds,
        fileTtlHours,
        maxFilesPerSession,
        skipSessionCheck,
        // Operator-editable copy: when several upload-capable servers share a
        // client the operator can hand-tune each tool's description on top of
        // the auto scope suffix (matches `knowledge`).
        descriptionOverride: { enabled: true, helperGeneration: true },
      }),
      // Always-on disambiguation primitive.
      { kind: "ask_user", descriptionOverride: { enabled: true, helperGeneration: true } },
    ];
  },
});

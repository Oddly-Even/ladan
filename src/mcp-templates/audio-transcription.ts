/**
 * `audio-transcription` template — upload an audio file in chat, get it
 * transcribed, and ask questions over the transcript.
 *
 * Flow: the host uploads an mp3/m4a/wav via the file-upload endpoint (same
 * mechanism as `file-workbench`); the ingest worker transcribes it with the
 * deployment's **default transcription model** (register one under Providers —
 * e.g. Berget KB-Whisper for Swedish), chunks + embeds the transcript, and the
 * tools below operate on it:
 *   - `transcribe` — return the transcript text with timestamps + structured
 *     per-segment timings (the headline tool).
 *   - `qa` / `summarize` — answer questions / summarize over the transcript
 *     (and any pinned collections), reusing the file-workbench graphs.
 *   - `ingest_audiofiles` / `list_files` — pull audio from URLs, see session files.
 *
 * Self-contained: it materializes its own tool set from the shared
 * `file_workbench_*` tool kinds (the kinds are implementations, not a
 * dependency on a file-workbench *server*), so an operator never has to stand
 * up a file-workbench server alongside it. Distinct from `file-workbench` only
 * in intent + default tool surface; it shares the upload path (see
 * `FILE_UPLOAD_TEMPLATE_IDS` in mcp-upload.ts) and the same session/TTL
 * semantics.
 */
import { defineMcpTemplate } from "@/lib/mcp/templates";

const STATIC_TOOL_DESCRIPTION = { enabled: false, helperGeneration: false } as const;

export default defineMcpTemplate({
  id: "audio-transcription",
  name: "Audio transcription",
  description:
    "Upload an audio file (mp3, m4a, wav, …) in chat and get it transcribed with timestamps, then ask questions or summarize. " +
    "Transcription uses the transcription model selected for this server (register one under Providers — e.g. Berget KB-Whisper for Swedish audio). " +
    "Upload bytes via the file endpoint; the LLM then calls `transcribe` (or `qa` / `summarize`) referencing the file by id. " +
    "Optional `Mcp-Session-Id` header chooses session-scoped (ephemeral, TTL) vs host-scoped (permanent) storage.",
  tags: [{ key: "template:audio-transcription", label: "Audio transcription", kind: "system" }],
  parameters: {
    pinned_collections: {
      type: "collection_list",
      label: "Pinned collections",
      description:
        "Optional collections to blend into Q&A alongside the transcript. Must share the embedding model below.",
      required: false,
    },
    embedding_model_id: {
      type: "embedding_model_single",
      label: "Embedding model",
      description:
        "Registered embedding model used to index transcripts (so qa works). Must match every pinned collection's embedding model.",
      required: true,
    },
    completion_model_id: {
      type: "completion_model_single",
      label: "Chat model",
      description: "Registered completion model used for qa and summarize over the transcript.",
      required: true,
    },
    transcription_model_id: {
      type: "transcription_model_single",
      label: "Transcription model",
      description:
        "Registered transcription model that turns uploaded audio into text at ingest time (register one under Providers — e.g. Berget KB-Whisper for Swedish audio).",
      required: true,
    },
    file_ttl_hours: {
      type: "number",
      label: "File TTL (hours)",
      description: "How long uploaded audio + transcripts live before automatic cleanup.",
      required: false,
      defaultValue: 24,
      min: 1,
      max: 24 * 30,
    },
    max_files_per_session: {
      type: "number",
      label: "Max concurrent files per chat session",
      description: "Soft cap; the upload endpoint returns HTTP 429 when reached.",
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
        // Proxy of the file-workbench URL-ingest tool, exposed under an
        // audio-specific name so this template is self-contained — an operator
        // setting up an audio-transcription server never has to also enable a
        // file-workbench server to get audio in.
        kind: "file_workbench_ingest_url",
        name: "ingest_audiofiles",
        title: "Ingest audio files",
        description:
          "Pull one or more audio files (mp3, m4a, wav, …) into this session from HTTPS URLs — a signed URL the host minted, or a self-URL from the /api/uploads staging endpoint. On ingest each file is transcribed and indexed so it's ready to use; this tool returns a file_id per URL (composite '{name}#{uuid}'), NOT the transcript. To read the transcript with timestamps call `transcribe`; to ask about or condense it call `qa` / `summarize` — pass the file_id verbatim. Multiple URLs ingest in parallel. Bytes never travel over MCP; only URLs do.",
        descriptionOverride: STATIC_TOOL_DESCRIPTION,
      },
      {
        kind: "file_workbench_list_files",
        name: "list_files",
        skipSessionCheck,
        descriptionOverride: STATIC_TOOL_DESCRIPTION,
      },
      {
        kind: "file_workbench_transcribe",
        name: "transcribe",
        skipSessionCheck,
        descriptionOverride: STATIC_TOOL_DESCRIPTION,
      },
      {
        kind: "file_workbench_audio_metadata",
        name: "audio_metadata",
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
    ];
  },
});

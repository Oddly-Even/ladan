/**
 * `audio-transcription` template — upload an audio file in chat, get it
 * transcribed, and ask questions over the transcript.
 *
 * Flow: ingest → transcribe → get_transcript → qa. The host uploads an
 * mp3/m4a/wav via the file-upload endpoint (same mechanism as
 * `file-workbench`); ingest stores the bytes and probes container metadata
 * only. The billed (per-minute) transcription runs when the `transcribe` tool
 * is called — so on manual-approval hosts the metered provider call is exactly
 * the call the user approves — and the transcript is then chunked + embedded
 * for `qa`/`summarize`:
 *   - `transcribe` — starts the transcription (with a deterministic cost
 *     quote); start-only, never returns the transcript.
 *   - `get_transcript` — free read of the finished transcript: text with
 *     timestamps + structured per-segment timings (the headline tool);
 *     `wait` long-polls a running transcription, bounded by the audio length.
 *   - `audio_metadata` — free read: container/codec/duration + the estimated
 *     transcription cost (the dry-run before committing to transcribe).
 *   - `qa` / `summarize` — answer questions / summarize over the transcript
 *     (and any pinned collections), reusing the file-workbench graphs.
 *     Untranscribed audio is rejected with a "call transcribe first" pointer.
 *   - `ingest_audiofiles` / `list_files` — pull audio from URLs, see session files.
 *
 * Self-contained: it builds its own tool set from the shared `fileToolDefs`
 * helper (the file tool kinds are implementations, not a dependency on a
 * file-workbench *server*), so an operator never has to stand up a
 * file-workbench server alongside it. Distinct from `file-workbench` only in
 * intent + default tool surface. It accepts uploads because it emits the file
 * intake kind (the upload gate derives "accepts uploads" from the tools, not a
 * template id), and it accepts AUDIO specifically because its intake tool
 * carries a `transcriptionModelId`.
 */
import { defineMcpTemplate } from "@/lib/mcp/templates";
import { fileToolDefs } from "@/mcp-templates/shared/file-tools";

export default defineMcpTemplate({
  id: "audio-transcription",
  name: "Audio transcription",
  description:
    "Upload an audio file (mp3, m4a, wav, …) in chat and get it transcribed with timestamps, then ask questions or summarize. " +
    "Transcription uses the transcription model selected for this server (register one under Providers — e.g. KB-Whisper for Swedish audio) " +
    "and runs when the LLM calls `transcribe` — billed per minute, with the estimated cost quoted up front. " +
    "Upload bytes via the file endpoint; the LLM calls `transcribe` to start, `get_transcript` once ready, then `qa` / `summarize` over the transcript, referencing the file by id. " +
    "Optional `Mcp-Session-Id` header chooses session-scoped (ephemeral, TTL) vs host-scoped (permanent) storage.",
  tags: [{ key: "template:audio-transcription", label: "Audio transcription", kind: "system" }],
  parameters: {
    pinned_collections: {
      type: "collection_list",
      label: "Extra collections",
      description:
        "Optional standing collections this endpoint also searches, alongside the transcript. Their embedding model is used for transcripts too. An API-key grant can further narrow which of these a given integration reaches.",
      required: false,
    },
    // Locked on: audio intake IS this template. Declared as a parameter so it
    // presents like knowledge's switchable toggle, with the settings nested.
    enable_file_upload: {
      type: "boolean",
      label: "Accept file uploads",
      description:
        "Callers upload audio into a chat session; it's transcribed and indexed for transcribe/qa/summarize. Always on for this template.",
      defaultValue: true,
      locked: true,
    },
    embedding_model_id: {
      type: "embedding_model_single",
      label: "Embedding model",
      description:
        "Registered embedding model used to index transcripts (so qa works). When you pin collections it is taken from them automatically.",
      required: true,
      dependsOn: "enable_file_upload",
      deriveFromCollections: "pinned_collections",
    },
    completion_model_id: {
      type: "completion_model_single",
      label: "Chat model",
      description: "Registered completion model used for qa and summarize over the transcript.",
      required: true,
      dependsOn: "enable_file_upload",
    },
    transcription_model_id: {
      type: "transcription_model_single",
      label: "Transcription model",
      description:
        "Registered transcription model the `transcribe` tool turns uploaded audio into text with (register one under Providers — e.g. KB-Whisper for Swedish audio).",
      required: true,
      dependsOn: "enable_file_upload",
    },
    file_ttl_hours: {
      type: "number",
      label: "File TTL (hours)",
      description: "How long uploaded audio + transcripts live before automatic cleanup.",
      required: false,
      defaultValue: 24,
      min: 1,
      max: 24 * 30,
      dependsOn: "enable_file_upload",
    },
    max_files_per_session: {
      type: "number",
      label: "Max concurrent files per chat session",
      description: "Soft cap; the upload endpoint returns HTTP 429 when reached.",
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
    const pinnedCollectionIds = Array.isArray(params.pinned_collections)
      ? (params.pinned_collections as string[])
      : [];
    const embedding_model_id =
      typeof params.embedding_model_id === "string" ? params.embedding_model_id : "";
    const completion_model_id =
      typeof params.completion_model_id === "string" ? params.completion_model_id : "";
    const transcription_model_id =
      typeof params.transcription_model_id === "string" ? params.transcription_model_id : "";
    const skipSessionCheck = params.skip_session_check === true;
    const fileTtlHours = typeof params.file_ttl_hours === "number" ? params.file_ttl_hours : 24;
    const maxFilesPerSession =
      typeof params.max_files_per_session === "number" ? params.max_files_per_session : 20;

    // The intake tool carries `transcriptionModelId`, which is what lets the
    // upload gate accept audio for this server. Exposed under an audio-specific
    // name + copy so an operator never has to also stand up a file-workbench
    // server to get audio in.
    return [
      ...fileToolDefs({
        consumers: [
          "ingest",
          "list",
          "transcribe",
          "getTranscript",
          "transcriptionStatus",
          "audioMetadata",
          "qa",
          "summarize",
        ],
        embeddingModelId: embedding_model_id,
        completionModelId: completion_model_id,
        transcriptionModelId: transcription_model_id,
        pinnedCollectionIds,
        fileTtlHours,
        maxFilesPerSession,
        skipSessionCheck,
        names: { ingest: "ingest_audiofiles" },
        ingestTitle: "Ingest audio files",
        ingestDescription:
          "Pull one or more audio files (mp3, m4a, wav, …) into this session from HTTPS URLs — a signed URL the host minted, or a self-URL from the /api/uploads staging endpoint. Ingest only stores the file and probes its metadata — it does NOT transcribe (transcription is billed and starts only when `transcribe` is called). Returns a file_id per URL (composite '{name}#{uuid}'). After ingesting, just confirm the upload to the user — do NOT call transcribe unprompted; wait until they ask for the transcript or about the content. Multiple URLs ingest in parallel. Bytes never travel over MCP; only URLs do.",
        // Operator-editable copy on top of the auto scope suffix (matches `knowledge`).
        descriptionOverride: { enabled: true, helperGeneration: true },
      }),
      // Always-on disambiguation primitive.
      { kind: "ask_user", descriptionOverride: { enabled: true, helperGeneration: true } },
    ];
  },
});

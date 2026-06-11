# Audio transcription

The `audio-transcription` MCP template lets a chat host upload an audio file (mp3, m4a, wav, ogg, flac, webm), transcribe it with timestamps, then ask questions or summarize it. It is the speech-to-text counterpart to [file-workbench](./file-workbench.md).

## The template

A server minted from `audio-transcription` exposes:

| Tool                   | Purpose                                                                                                                       |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `ingest_audiofiles`    | Ingest audio by URL (host bucket, signed S3, public HTTPS, or a Ladan staging URL). Stores + probes only.                     |
| `transcribe`           | Start the billed transcription (first call, with a cost quote), then return the transcript with timestamps.                   |
| `transcription_status` | Free poll companion: not_started / transcribing / ready / failed (with the error) + the cost estimate. Never starts anything. |
| `audio_metadata`       | Free read: container, codec, bitrate, sample rate, channels, tags, duration, and the estimated transcription cost.            |
| `list_files`           | List the audio files in the current MCP session.                                                                              |
| `qa` / `summarize`     | Q&A and summarization over the transcript, optionally blended with pinned Collections.                                        |

Template parameters: `transcription_model_id` (required), `embedding_model_id` (indexes transcripts for `qa`), `completion_model_id` (the `qa`/`summarize` LLM), optional `pinned_collections`, plus `file_ttl_hours` (default 24) and `max_files_per_session` (default 20).

## The flow: ingest → transcribe → qa

**Ingest never transcribes.** `ingest_audiofiles` stores the bytes and probes container metadata with `music-metadata` — local and free. The file flips to `ready` meaning "uploaded"; its transcript fields stay null.

**`transcribe` is where the money moves.** The first call on an untranscribed file claims it, enqueues the `transcribe-audio` job (it rides the file-ingest worker), and returns `status: "started"` with a deterministic cost quote — probed duration × the model's per-minute rate. On hosts with manual tool-call approval, the call the user approves is exactly the metered provider call. The job transcribes, chunks + embeds the transcript, and flips the file back to `ready`. A second `transcribe` call then returns the transcript.

**`transcription_status` is the poll.** A free read returning `not_started` (with the cost quote), `transcribing`, `ready`, or `failed` (with the error) — so progress checks don't render as repeated "Transcribe audio" calls in chat, and a failed job surfaces its error instead of an eternal "processing". The transcribe-audio job runs with a **single attempt** (BullMQ never silently re-bills); calling `transcribe` on a `failed` file is the explicit retry.

**`qa`/`summarize` need the transcript.** Called on untranscribed audio, they return an error pointing at `transcribe`. Once transcribed, they retrieve over the transcript chunks like any other file.

Calls on a file still `queued`/`processing` return an error result with a "check `transcription_status`, then retry" instruction rather than blocking. The tool descriptions also steer models away from transcribing unprompted — uploading a file alone is not a reason to start a billed transcription.

Audio uploads are **exclusive to servers whose file intake carries a transcription model** (in practice: `audio-transcription` servers and grant surfaces with the audio tools). A plain file-workbench server rejects audio MIME types with a 415.

## Cost transparency

Both audio tools carry a deterministic price tag, computed as probed duration × `pricePerMinute` (no usage-history heuristics):

- `audio_metadata.estimated_transcription_cost` — the free dry-run before committing.
- `transcribe`'s start response (`estimated_cost`) — restated at the moment the job begins.

The shape is `{ amount, currency, basis }`, where `basis` explains a missing amount: `"quote"` (amount is the price), `"already_transcribed"` (sunk cost, amount 0 — reading is free), `"unknown_duration"` (the container probe could not determine length), or `"unpriced_model"` (no per-minute price registered).

## Transcription models: a fourth model kind

Transcription joins **embedding**, **completion**, and **rerank** as a model kind operators register under **Providers**. A `transcription_model` row binds a provider credential to a wire model name (e.g. `whisper-1`, `KBLab/kb-whisper-large`) with optional per-minute pricing.

- **Providers**: `openai` and `openai-compatible` credentials work (the latter covers self-hosted Whisper, KB-Whisper, vLLM, etc., via `baseURL`). `anthropic` has no transcription endpoint and is rejected.
- **Per-server pinning with a deployment default — and a per-grant override.** On template servers the `transcription_model_id` parameter picks the model. On universal endpoints (the grant surface) the precedence is: the grant's transcription-model override (set in the Access wizard's Models section) → the deployment default. The first model registered becomes the default automatically; `Set as default` moves it; a partial unique index enforces at most one default. A grant override also enables the audio tools when no default exists at all.
- **Billing is per minute of audio**, not per token: `pricePerMinute` + a 3-letter currency, both set or both null. Usage is recorded by the transcribe-audio job with the rounded audio duration. See the per-call cost tracking in [Observability](./observability.md).
- The transcription request asks the provider for `verbose_json` with segment-level timestamps. When a provider answers in a shape the AI SDK rejects, Ladan salvages the (already billed) transcript straight from the response body before considering a retry; a provider that only does plain text still works — the transcript collapses to one whole-clip segment.

Register and edit transcription models from the **Providers** page (`new-transcription-model-dialog`, `edit-transcription-model-dialog`). The `(credential, modelName)` pair is immutable once created. Name and pricing are editable.

## What `transcribe` returns

`transcribe` takes an optional `file_id` (defaults to the latest audio in the session) and an optional `format`:

- **Started** (first call on an untranscribed file): a poll instruction in text, plus structured content with `status: "started"`, the `estimated_cost`, and empty `segments`.
- **Ready**: the transcript in the requested `format` — `text` (default, inline `[mm:ss]` timestamps derived from segment boundaries), `srt` (SubRip subtitles), or `vtt` (WebVTT subtitles); the subtitle renderers live in `src/lib/files/transcript-formats.ts`. Structured content carries `{ file_id, name, status: "ready", language, duration_seconds, estimated_cost, segments: [{ start, end, text }] }` and is identical for every `format`.

Both `transcribe` and `audio_metadata` declare an MCP `outputSchema`, so clients get a typed contract for the structured result via `tools/list`. `transcribe` also registers a `ui://transcript-viewer/transcript` resource so MCP Apps hosts render a scrollable, timestamped transcript view. Non-audio files passed to it are rejected with an explicit error.

## Stored fields

Ingest writes `audioMetadata` (jsonb) + `durationSeconds` onto the `uploaded_file` row. The transcribe-audio job adds `transcriptSegments` (jsonb) and `transcriptLanguage`, and chunks + embeds the transcript markdown (`[mm:ss] text` per segment) like any other file so `qa`/`summarize` retrieve over it. A `ready` audio row with null `transcriptSegments` is by definition untranscribed.

## Playground

The MCP playground (a server's detail page) mirrors the real wire flow:

1. **Temp uploads panel**: `POST /api/uploads` stages bytes and returns a signed `/api/uploads/{id}` URL. It never ingests. The operator copies the URL into a tool that accepts one.
2. Call `ingest_audiofiles` with that URL. The server stores + probes and returns a `file_id`.
3. Call `transcribe` to start the billed transcription. The **Files-in-session panel** (the server's `list_files` output) auto-polls every 2 s while the file is `queued`/`processing`, so the operator watches it flip to `ready` exactly as a real client would. Call `transcribe` again for the transcript.

This intentionally avoids any server-side shortcut that a real MCP client wouldn't have. Upload is staging-only. Ingest stores; transcription is the transcribe tool's job.

Source: `src/mcp-templates/audio-transcription.ts`, `src/lib/files/extractors/audio.ts`, `src/lib/files/process-audio-transcription.ts`, `src/lib/files/transcript-formats.ts`, `src/lib/mcp/tools/audio/transcribe.ts`, `src/lib/mcp/tools/audio/audio-metadata.ts`, `src/lib/providers/transcription-models.ts`.

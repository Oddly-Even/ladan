# Audio transcription

The `audio-transcription` MCP template lets a chat host upload an audio file (mp3, m4a, wav, ogg, flac, webm) and get it transcribed with timestamps, then ask questions or summarize it — the speech-to-text counterpart to [file-workbench](./file-workbench.md).

## The template

A server minted from `audio-transcription` exposes:

| Tool                | Purpose                                                                                           |
| ------------------- | ------------------------------------------------------------------------------------------------- |
| `ingest_audiofiles` | Ingest audio by URL (host bucket, signed S3, public HTTPS, or a Ladan staging URL).               |
| `transcribe`        | Return the transcript — inline `[mm:ss]` timestamps in text, plus structured per-segment timings. |
| `audio_metadata`    | Return technical metadata: container, codec, bitrate, sample rate, channels, tags, duration.      |
| `list_files`        | List the audio files in the current MCP session.                                                  |
| `qa` / `summarize`  | Q&A and summarization over the transcript, optionally blended with pinned Collections.            |

Template parameters: `transcription_model_id` (required), `embedding_model_id` (indexes transcripts for `qa`), `completion_model_id` (the `qa`/`summarize` LLM), optional `pinned_collections`, plus `file_ttl_hours` (default 24) and `max_files_per_session` (default 20).

**Transcription happens at ingest, not at tool-call time.** `ingest_audiofiles` runs the transcription provider through the file-ingest worker; `transcribe` and `audio_metadata` then just read the stored result. A `transcribe` call on a file still `queued`/`processing` returns a short "still processing" message rather than blocking.

Audio uploads are **exclusive to `audio-transcription` servers** — file-workbench rejects audio MIME types with a 415 and an explicit "use an audio-transcription template server" error.

## Transcription models — a fourth model kind

Transcription joins **embedding**, **completion**, and **rerank** as a model kind operators register under **Providers**. A `transcription_model` row binds a provider credential to a wire model name (e.g. `whisper-1`, `KBLab/kb-whisper-large`) with optional per-minute pricing.

- **Providers** — `openai` and `openai-compatible` credentials work (the latter covers self-hosted Whisper, Berget KB-Whisper, vLLM, etc., via `baseURL`). `anthropic` has no transcription endpoint and is rejected.
- **One default.** Unlike rerank (which is pinned per tool), audio ingest resolves the **single deployment-default** transcription model at ingest time. The first model registered becomes the default automatically; `Set as default` moves it. A partial unique index enforces at most one default.
- **Billing is per minute of audio**, not per token — `pricePerMinute` + a 3-letter currency, both set or both null. Usage is recorded with the rounded audio duration; see the per-call cost tracking in [Observability](./observability.md).

Register and edit transcription models from the **Providers** page (`new-transcription-model-dialog`, `edit-transcription-model-dialog`). The `(credential, modelName)` pair is immutable once created; name and pricing are editable.

## What `transcribe` returns

`transcribe` takes an optional `file_id` (defaults to the latest audio in the session) and returns:

- **Text** — the transcript with inline `[mm:ss]` timestamps derived from segment boundaries.
- **Structured content** — `{ file_id, name, language, duration_seconds, segments: [{ start, end, text }] }`, where `language` is the ISO-639-1 code the provider detected.

It also registers a `ui://transcript-viewer/transcript` resource so MCP Apps hosts render a scrollable, timestamped transcript view. Non-audio files passed to it are rejected with an explicit error.

`audio_metadata` returns the file's container/codec/bitrate/sampleRate/channels/lossless flag plus flattened ID3/Vorbis tags, probed at ingest with the `music-metadata` library (independent of the transcription provider; null fields where a format doesn't carry them).

## Stored fields

Audio ingest writes onto the `uploaded_file` row: `transcriptSegments` (jsonb), `transcriptLanguage`, `durationSeconds`, and `audioMetadata` (jsonb). The transcript markdown (`[mm:ss] text` per segment) is chunked and embedded like any other file so `qa`/`summarize` retrieve over it.

## Playground

The MCP playground (a server's detail page) mirrors the real wire flow:

1. **Temp uploads panel** — `POST /api/uploads` stages bytes and returns a signed `/api/uploads/{id}` URL. It never ingests; the operator copies the URL into a tool that accepts one.
2. Call `ingest_audiofiles` with that URL — the server transcribes and returns a `file_id`.
3. **Files-in-session panel** — reads the server's `list_files` output and auto-polls every 2 s while a file is `queued`/`processing`, so the operator watches it flip to `ready` exactly as a real client would.

This intentionally avoids any server-side shortcut that a real MCP client wouldn't have — upload is staging-only; ingest (and therefore transcription) is the tool's job.

Source: `src/mcp-templates/audio-transcription.ts`, `src/lib/files/extractors/audio.ts`, `src/lib/mcp/tools/file-workbench/transcribe.ts`, `src/lib/mcp/tools/file-workbench/audio-metadata.ts`, `src/lib/providers/transcription-models.ts`.

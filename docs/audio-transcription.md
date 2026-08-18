# Audio transcription

The `audio` capability on a service channel lets a chat host upload an audio file (mp3, m4a, wav, ogg, flac, webm), transcribe it with timestamps, then ask questions or summarize it. It is the speech-to-text counterpart to [file-workbench](./file-workbench.md). The **Audio transcription** service preset creates a service with exactly this shape (see [Services](./services.md)).

## The tools

A channel whose service declares `audio` (the preset pairs it with `file_workbench`) exposes:

| Tool                   | Purpose                                                                                                                       |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------- |
| `ingest_urls`          | Ingest audio by URL (host bucket, signed S3, public HTTPS, or a Ladan staging URL). Stores + probes only.                     |
| `transcribe`           | Start the billed transcription, with a deterministic cost quote. Start-only — it never returns the transcript.                |
| `get_transcript`       | Free read of the finished transcript (timestamps, SRT/VTT). `wait=true` waits for a running transcription, bounded.           |
| `transcription_status` | Free poll companion: not_started / transcribing / ready / failed (with the error) + the cost estimate. Never starts anything. |
| `audio_metadata`       | Free read: container, codec, bitrate, sample rate, channels, tags, duration, and the estimated transcription cost.            |
| `list_files`           | List the audio files in the current workspace.                                                                                |
| `qa` / `summarize`     | Q&A and summarization over the transcript, optionally blended with pinned Collections.                                        |

There are no per-surface parameters. The transcription model is the **deployment default**, transcripts are indexed with the default embedding model, and `qa` / `summarize` run on the default completion model (with none registered, they are not emitted). File TTL (24 hours) and the per-workspace cap (20 files) are pipeline defaults with no knobs. The channel's collection ceiling blends into `qa` retrieval alongside the transcripts.

## The flow: ingest → transcribe → get_transcript → qa

**Ingest never transcribes.** `ingest_urls` stores the bytes and probes container metadata with `music-metadata` — local and free. The file flips to `ready` meaning "uploaded"; its transcript fields stay null.

**`transcribe` is where the money moves — and it only starts.** The first call on an untranscribed file claims it, enqueues the `transcribe-audio` job (it rides the file-ingest worker), and returns `status: "started"` with a deterministic cost quote — probed duration × the model's per-minute rate. On hosts with manual tool-call approval, the call the user approves is exactly the metered provider call. The job transcribes, chunks + embeds the transcript, and flips the file back to `ready`. Calling `transcribe` on an already-transcribed file returns a short `status: "already_transcribed"` notice (nothing re-billed) pointing at `get_transcript` — so a fetch never renders as a second "Transcribe audio" step in chat.

**`get_transcript` delivers the result — free.** It returns the transcript text plus structured per-segment timings, and never starts a transcription (untranscribed audio gets an error pointing at `transcribe`). While a transcription is running, `wait=true` turns the call into a bounded long-poll: the server polls the file's row and returns the transcript the moment it lands. The budget is derived from the probed audio length (~1× realtime, floored at 20 s, capped at 110 s; 60 s when the duration is unknown), so the call always hands the turn back well under common request timeouts; on timeout it returns a non-error "still transcribing" notice. During the wait the server emits MCP progress notifications when the client sent a `progressToken` — clients that plan to wait longer than their per-request timeout (the TypeScript SDK defaults to 60 s) should send one and set `resetTimeoutOnProgress`. This is what lets an assistant say "I'll wait for it" truthfully: start, wait, and answer within a single turn.

**`transcription_status` is the poll.** A free read returning `not_started` (with the cost quote), `transcribing`, `ready`, or `failed` (with the error) — so progress checks don't render as repeated "Transcribe audio" calls in chat, and a failed job surfaces its error instead of an eternal "processing". The transcribe-audio job runs with a **single attempt** (BullMQ never silently re-bills); calling `transcribe` on a `failed` file is the explicit retry.

**`qa`/`summarize` need the transcript.** Called on untranscribed audio, they return an error pointing at `transcribe`. Once transcribed, they retrieve over the transcript chunks like any other file.

The tool descriptions steer models away from transcribing unprompted — uploading a file alone is not a reason to start a billed transcription — and away from promising to deliver the transcript later (a model cannot send messages after its turn ends; it either waits via `get_transcript` or tells the user to ask again).

Audio uploads are accepted only when the channel's `ingest_urls` intake carries a transcription model, which on a runtime channel means a **deployment-default transcription model is registered**. The transcript tools (`transcribe`, `get_transcript`, `transcription_status`, `audio_metadata`) sit in the `audio` capability, so a service that does not declare it never exposes them. With no default transcription model registered, audio MIME types are rejected with a 415.

## Cost transparency

Both audio tools carry a deterministic price tag, computed as probed duration × `pricePerMinute` (no usage-history heuristics):

- `audio_metadata.estimated_transcription_cost` — the free dry-run before committing.
- `transcribe`'s start response (`estimated_cost`) — restated at the moment the job begins.

The shape is `{ amount, currency, basis }`, where `basis` explains a missing amount: `"quote"` (amount is the price), `"already_transcribed"` (sunk cost, amount 0 — reading is free), `"unknown_duration"` (the container probe could not determine length), or `"unpriced_model"` (no per-minute price registered).

## Transcription models: a fourth model kind

Transcription joins **embedding**, **completion**, and **rerank** as a model kind operators register under **Providers**. A `transcription_model` row binds a provider credential to a wire model name (e.g. `whisper-1`, `KBLab/kb-whisper-large`) with optional per-minute pricing.

- **Providers**: `openai` and `openai-compatible` credentials work (the latter covers self-hosted Whisper, KB-Whisper, vLLM, etc., via `baseURL`). `anthropic` has no transcription endpoint and is rejected.
- **One deployment default, no per-surface pinning.** A service channel's runtime endpoint takes the deployment-default transcription model. The first model registered becomes the default automatically; `Set as default` moves it; a partial unique index enforces at most one default. Grants carry no model configuration.
- **Billing is per minute of audio**, not per token: `pricePerMinute` + a 3-letter currency, both set or both null. Usage is recorded by the transcribe-audio job with the rounded audio duration. See the per-call cost tracking in [Observability](./observability.md).
- The transcription request asks the provider for `verbose_json` with segment-level timestamps. When a provider answers in a shape the AI SDK rejects, Ladan salvages the (already billed) transcript straight from the response body before considering a retry; a provider that only does plain text still works — the transcript collapses to one whole-clip segment.

Register and edit transcription models from the **Providers** page (`new-transcription-model-dialog`, `edit-transcription-model-dialog`). The `(credential, modelName)` pair is immutable once created. Name and pricing are editable.

## What the tools return

`transcribe` takes an optional `file_id` (defaults to the latest audio in the workspace). Structured content is `{ file_id, name, status, duration_seconds, estimated_cost }` where `status` is `"started"` (the job was just kicked off) or `"already_transcribed"` (nothing started, fetch via `get_transcript`).

`get_transcript` takes an optional `file_id`, an optional `format`, and an optional `wait`:

- **Ready**: the transcript in the requested `format` — `text` (default, inline `[mm:ss]` timestamps derived from segment boundaries), `srt` (SubRip subtitles), or `vtt` (WebVTT subtitles); the subtitle renderers live in `src/lib/files/transcript-formats.ts`. Structured content carries `{ file_id, name, status: "ready", language, duration_seconds, estimated_cost, segments: [{ start, end, text }] }` and is identical for every `format`.
- **Transcribing** (job still running, with or without `wait`): a non-error result with `status: "transcribing"` and empty `segments`, telling the model to hand the turn back.

All audio tools declare an MCP `outputSchema`, so clients get a typed contract for the structured result via `tools/list`. `get_transcript` also registers a `ui://transcript-viewer/transcript` resource so MCP Apps hosts render a scrollable, timestamped transcript view. Non-audio files are rejected with an explicit error.

## Stored fields

Ingest writes `audioMetadata` (jsonb) + `durationSeconds` onto the `uploaded_file` row. The transcribe-audio job adds `transcriptSegments` (jsonb) and `transcriptLanguage`, and chunks + embeds the transcript markdown (`[mm:ss] text` per segment) like any other file so `qa`/`summarize` retrieve over it. A `ready` audio row with null `transcriptSegments` is by definition untranscribed.

## Playground

The operator playground mirrors the real wire flow:

1. **Temp uploads panel**: `POST /api/uploads` stages bytes and returns a signed `/api/uploads/{id}` URL. It never ingests. The operator copies the URL into a tool that accepts one.
2. Call `ingest_urls` with that URL. The server stores + probes and returns a `file_id`.
3. Call `transcribe` to start the billed transcription. The **Files-in-workspace panel** (the channel's `list_files` output) auto-polls every 2 s while the file is `queued`/`processing`, so the operator watches it flip to `ready` exactly as a real client would. Call `get_transcript` for the transcript — its Test form has a `wait` checkbox to exercise the bounded long-poll.

This intentionally avoids any server-side shortcut that a real MCP client wouldn't have. Upload is staging-only. Ingest stores; transcription is the transcribe tool's job.

Source: `src/lib/runtime/surface.ts`, `src/mcp-templates/shared/file-tools.ts`, `src/lib/files/extractors/audio.ts`, `src/lib/files/process-audio-transcription.ts`, `src/lib/files/transcript-formats.ts`, `src/lib/mcp/tools/audio/transcribe.ts`, `src/lib/mcp/tools/audio/get-transcript.ts`, `src/lib/mcp/tools/audio/audio-metadata.ts`, `src/lib/providers/transcription-models.ts`.

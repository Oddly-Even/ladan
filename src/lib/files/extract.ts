/**
 * Shared types for the file-extraction pipeline.
 *
 * Every supported format implements the `FileExtractor` contract and returns
 * `ExtractionResult` — concatenated full markdown plus structural segments
 * the chunker uses to attach citation locators (`pageRange`, `section`) to
 * each chunk.
 */
// type-only import — erased at runtime, so the extract → asset-store → schema
// → extract cycle never materializes as a runtime require loop.
import type { ImageSink } from "./asset-store";

export type ExtractedSegment = {
  /** Markdown content for this segment (one PDF page, one DOCX heading cluster, etc.). */
  markdown: string;
  /** "5" or "5-7" for PDFs. Undefined for non-paginated formats. */
  pageRange?: string;
  /** Heading path like "Introduction > Background" for DOCX. Undefined for others. */
  section?: string;
};

/** One time-coded span of a transcript. Seconds, relative to the start of the audio. */
export type TranscriptSegment = {
  start: number;
  end: number;
  text: string;
};

/**
 * Technical + tag metadata probed from the audio container itself (via
 * `music-metadata`), independent of the transcription provider. Persisted on
 * `uploaded_file.audio_metadata` and surfaced by the `audio_metadata` tool;
 * also the authoritative `duration` source (the transcription provider often
 * omits it). All fields null when probing fails or the format doesn't carry them.
 */
export type AudioMetadata = {
  /** Container format, e.g. "MPEG", "WAVE", "M4A". */
  container: string | null;
  /** Audio codec, e.g. "MPEG 1 Layer 3", "PCM", "AAC". */
  codec: string | null;
  durationSeconds: number | null;
  /** Bits per second. */
  bitrate: number | null;
  /** Samples per second, e.g. 44100. */
  sampleRate: number | null;
  numberOfChannels: number | null;
  lossless: boolean | null;
  /** Selected common tags (title/artist/album/year/genre/…) when present. */
  tags: Record<string, string | number> | null;
};

/**
 * Speech-to-text metadata, present only for transcribed audio. Persisted on
 * `uploaded_file` so the MCP transcribe tool can return precise per-segment
 * timestamps (the chunked transcript text already carries inline `[mm:ss]`
 * markers for citation-level timing).
 */
export type TranscriptMedia = {
  /** ISO-639-1 language the provider detected, e.g. "sv". Null when unreported. */
  language: string | null;
  /** Total audio duration in seconds. Null when the provider omits it. */
  durationSeconds: number | null;
  segments: TranscriptSegment[];
  /** Container/codec/bitrate/… probed from the file. Null when probing fails. */
  audioMetadata?: AudioMetadata | null;
};

export type ExtractionResult = {
  /** Concatenation of every segment's markdown — persisted to `uploaded_file.extracted_markdown`. */
  fullMarkdown: string;
  /** Total PDF page count; null for non-paginated formats. */
  pageCount: number | null;
  /** Structural segments — chunker uses these to compute per-chunk locator metadata. */
  segments: ExtractedSegment[];
  /** Present only for transcribed audio — see `TranscriptMedia`. */
  media?: TranscriptMedia;
};

/**
 * Raw transcription call result — the subset of the AI SDK's
 * `experimental_transcribe` shape the audio extractor consumes. Factored out
 * so the network call can be injected in tests (the repo uses dependency
 * injection rather than module mocks because vitest runs with `isolate:false`).
 */
export type RawTranscription = {
  text: string;
  segments: ReadonlyArray<{ text: string; startSecond: number; endSecond: number }>;
  language?: string;
  durationInSeconds?: number;
};

export type TranscribeFn = (bytes: Buffer) => Promise<RawTranscription>;

/**
 * Context handed to an extractor. Most extractors only need `bytes`; the audio
 * extractor also needs `mimeType` (for the provider request) and `attribution`
 * (to record a per-minute transcription `usage_event` against the right
 * file/collection/MCP scope). `transcribeOverride` lets tests stub the network
 * call while keeping model-resolution + usage-recording real.
 */
export type ExtractorContext = {
  bytes: Buffer;
  mimeType: string;
  attribution: ExtractorAttribution;
  /**
   * transcription_model.id to transcribe with (audio only). Resolved from the
   * MCP server's `transcription_model_id` param at upload and carried on the
   * `uploaded_file` row; the audio extractor requires it (no default fallback).
   */
  transcriptionModelId?: string | null;
  transcribeOverride?: TranscribeFn;
  /**
   * Sink for images pulled out of a document (DOCX embedded media, PDF page
   * images, markdown data-URIs / remote `<img>`). The extractor calls
   * `store()` per image; the sink uploads to S3 and returns a stable signed
   * URL to embed in the markdown. Undefined for callers without S3 (and for
   * the audio/plain-text extractors, which have no images) — extractors that
   * use it must no-op gracefully when it's absent. See `asset-store.ts`.
   */
  imageSink?: ImageSink;
};

export type ExtractorAttribution = {
  uploadedFileId?: string | null;
  collectionId?: string | null;
  mcpServerId?: string | null;
  mcpSessionId?: string | null;
  crawlRunId?: string | null;
};

export type FileExtractor = (ctx: ExtractorContext) => Promise<ExtractionResult>;

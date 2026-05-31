/**
 * Shared types for the file-extraction pipeline.
 *
 * Every supported format implements the `FileExtractor` contract and returns
 * `ExtractionResult` — concatenated full markdown plus structural segments
 * the chunker uses to attach citation locators (`pageRange`, `section`) to
 * each chunk.
 */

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
  transcribeOverride?: TranscribeFn;
};

export type ExtractorAttribution = {
  uploadedFileId?: string | null;
  collectionId?: string | null;
  mcpServerId?: string | null;
  mcpSessionId?: string | null;
  crawlRunId?: string | null;
};

export type FileExtractor = (ctx: ExtractorContext) => Promise<ExtractionResult>;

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

export type ExtractionResult = {
  /** Concatenation of every segment's markdown — persisted to `uploaded_file.extracted_markdown`. */
  fullMarkdown: string;
  /** Total PDF page count; null for non-paginated formats. */
  pageCount: number | null;
  /** Structural segments — chunker uses these to compute per-chunk locator metadata. */
  segments: ExtractedSegment[];
};

export type FileExtractor = (bytes: Buffer) => Promise<ExtractionResult>;

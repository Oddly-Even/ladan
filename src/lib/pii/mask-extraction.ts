import type { ExtractionResult } from "@/lib/files/extract";
import { maskPii } from "./scan";

/**
 * Mask configured personal-data kinds in a file extraction — every segment
 * (the chunker's input) plus the full markdown (persisted as `rawText` and
 * `uploaded_file.extracted_markdown`). MUST run before chunking/hashing/
 * embedding, see `maskPii`. Idempotent: placeholders contain no validated
 * matches, so double application is a no-op.
 */
export function maskExtractionPii(extraction: ExtractionResult): ExtractionResult {
  return {
    ...extraction,
    fullMarkdown: maskPii(extraction.fullMarkdown),
    segments: extraction.segments.map((s) => ({ ...s, markdown: maskPii(s.markdown) })),
  };
}

import type { ExtractionResult } from "@/lib/files/extract";
import { maskPii } from "./scan";
import { getPiiSafeSet } from "./safe-list";

/**
 * Mask configured personal-data kinds in a file extraction — every segment
 * (the chunker's input) plus the full markdown (persisted as `rawText` and
 * `uploaded_file.extracted_markdown`). MUST run before chunking/hashing/
 * embedding, see `maskPii`. Loads the safe set once for the whole extraction
 * (an extraction can have hundreds of segments). Idempotent: placeholders
 * contain no validated matches, so double application is a no-op.
 */
export async function maskExtractionPii(extraction: ExtractionResult): Promise<ExtractionResult> {
  const safe = await getPiiSafeSet();
  return {
    ...extraction,
    fullMarkdown: maskPii(extraction.fullMarkdown, undefined, safe),
    segments: extraction.segments.map((s) => ({
      ...s,
      markdown: maskPii(s.markdown, undefined, safe),
    })),
  };
}

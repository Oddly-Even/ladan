/**
 * Chunk extracted segments while preserving citation locators.
 *
 * Strategy: chunk each segment independently and inherit its
 * `pageRange` / `section` metadata. This means a single chunk never
 * straddles a page boundary or a heading boundary — which keeps citations
 * unambiguous ("page 5" vs "pages 5-7") at the cost of slightly smaller
 * cross-boundary semantic windows. Acceptable trade for clean citations,
 * and a chunker that handles span-merging can come in a v2 if needed.
 *
 * For non-paginated formats (TXT, MD) the extractor returns a single
 * segment with no locator metadata, so all chunks come back with both
 * fields undefined.
 */
import { splitText, type ChunkingOptions } from "@/lib/indexer/chunking";
import type { ExtractedSegment } from "./extract";

export type LocatedChunk = {
  text: string;
  pageRange?: string | null;
  section?: string | null;
};

export async function chunkWithLocators(
  segments: ExtractedSegment[],
  opts: ChunkingOptions,
): Promise<LocatedChunk[]> {
  const out: LocatedChunk[] = [];
  for (const seg of segments) {
    if (!seg.markdown.trim()) continue;
    const pieces = await splitText(seg.markdown, opts);
    for (const piece of pieces) {
      out.push({
        text: piece,
        pageRange: seg.pageRange ?? null,
        section: seg.section ?? null,
      });
    }
  }
  return out;
}

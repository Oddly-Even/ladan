/**
 * PDF → markdown extractor backed by `unpdf` (pure JS, builds on PDF.js).
 *
 * Strategy: ask unpdf for per-page text (no merge), wrap each page as
 * `## Page N\n\n<text>` so the markdown contract is honored. Locator metadata
 * is exact — every page becomes a segment with `pageRange = String(pageNumber)`.
 * The chunker can later widen `pageRange` to spans when a chunk straddles
 * page boundaries.
 *
 * Layout fidelity is baseline (no automatic table reconstruction or figure
 * detection). For richer extraction operators swap in a cloud parser
 * (LlamaParse, Mistral OCR) via the extractor registry — same contract,
 * different module.
 */
import { extractText } from "unpdf";
import type { ExtractionResult, FileExtractor } from "../extract";

export const pdfExtractor: FileExtractor = async ({ bytes }) => {
  // unpdf accepts a Uint8Array. Buffer extends Uint8Array so this is a
  // zero-copy view; pass through directly.
  const { totalPages, text } = await extractText(
    new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength),
  );

  const pageTexts: string[] = Array.isArray(text) ? text : [text];

  const segments = pageTexts.map((pageText, idx) => {
    const pageNumber = idx + 1;
    const trimmed = pageText.trim();
    const markdown = trimmed
      ? `## Page ${pageNumber}\n\n${trimmed}`
      : `## Page ${pageNumber}\n\n*(no extractable text on this page)*`;
    return {
      markdown,
      pageRange: String(pageNumber),
    };
  });

  const result: ExtractionResult = {
    fullMarkdown: segments.map((s) => s.markdown).join("\n\n"),
    pageCount: totalPages,
    segments,
  };
  return result;
};

/**
 * Plain-text + Markdown extractors. Both decode UTF-8 from the uploaded bytes
 * and emit a single segment with no locator metadata. Markdown is passed
 * through unchanged (it's already markdown); plain text is treated as
 * markdown-equivalent (chunker doesn't care about formatting fidelity).
 *
 * Markdown heading-based segmentation could populate `section` later — defer
 * until a use case asks for cited TXT/MD segments.
 */
import type { ExtractionResult, FileExtractor } from "../extract";

function decodeAsString(bytes: Buffer): string {
  return bytes.toString("utf8").trim();
}

export const plainTextExtractor: FileExtractor = async ({ bytes }) => {
  const text = decodeAsString(bytes);
  const result: ExtractionResult = {
    fullMarkdown: text,
    pageCount: null,
    segments: text ? [{ markdown: text }] : [],
  };
  return result;
};

export const markdownExtractor: FileExtractor = async ({ bytes }) => {
  const md = decodeAsString(bytes);
  const result: ExtractionResult = {
    fullMarkdown: md,
    pageCount: null,
    segments: md ? [{ markdown: md }] : [],
  };
  return result;
};

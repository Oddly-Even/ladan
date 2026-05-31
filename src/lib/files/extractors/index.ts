/**
 * Registry of file extractors keyed by MIME type. Swapping a parser (e.g.
 * subbing LlamaParse in for `unpdf`) is a one-line change here — every
 * downstream consumer (worker, chunker, search) uses the same
 * `FileExtractor` contract regardless of which library is doing the work.
 *
 * Supported MIME types in v1:
 *   - application/pdf
 *   - application/vnd.openxmlformats-officedocument.wordprocessingml.document  (DOCX)
 *   - text/markdown
 *   - text/plain
 *   - audio/*  (mp3, m4a, wav, ogg, flac, webm) → transcribed to text
 *
 * `getExtractor(mime)` returns null for unsupported types; the upload
 * endpoint returns 415 in that case.
 */
import type { FileExtractor } from "../extract";
import { pdfExtractor } from "./pdf";
import { docxExtractor } from "./docx";
import { markdownExtractor, plainTextExtractor } from "./plain";
import { audioExtractor } from "./audio";

const EXTRACTORS: Record<string, FileExtractor> = {
  "application/pdf": pdfExtractor,
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": docxExtractor,
  "text/markdown": markdownExtractor,
  "text/plain": plainTextExtractor,
  // Audio → transcription. All map to the same extractor; the provider sniffs
  // the actual codec from the bytes. `audio/mp4` / `audio/x-m4a` are the two
  // common m4a labels; `audio/x-wav` is an older wav alias.
  "audio/mpeg": audioExtractor,
  "audio/mp4": audioExtractor,
  "audio/x-m4a": audioExtractor,
  "audio/wav": audioExtractor,
  "audio/x-wav": audioExtractor,
  "audio/ogg": audioExtractor,
  "audio/flac": audioExtractor,
  "audio/webm": audioExtractor,
};

export function getExtractor(mimeType: string): FileExtractor | null {
  // Strip any `; charset=...` parameters the client may append.
  const base = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  return EXTRACTORS[base] ?? null;
}

/** Operator-facing list of supported MIME types — used by the upload endpoint for validation messages. */
export const SUPPORTED_MIME_TYPES = Object.keys(EXTRACTORS);

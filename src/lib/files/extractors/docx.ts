/**
 * DOCX → markdown extractor.
 *
 * Pipeline:
 *   1. `mammoth.convertToHtml({ buffer })` — DOCX → semantic HTML preserving
 *      `<h1>`..`<h6>`, paragraphs, lists, tables.
 *   2. `turndown` — HTML → markdown (turndown is already in deps for crawl
 *      content; reusing keeps a single markdown-conversion code path).
 *   3. Split the markdown into segments by ATX-heading boundaries, tracking
 *      a heading stack so each segment carries its full `section` path
 *      (e.g. "Introduction > Background").
 *
 * Sections without locators (rare — content before the first heading) get
 * `section: undefined` so the chunker emits a chunk with no `section` set.
 */
import mammoth from "mammoth";
import TurndownService from "turndown";
import { assertZipWithinBounds } from "../zip-guard";
import type { ExtractionResult, ExtractedSegment, FileExtractor } from "../extract";

// One shared TurndownService — config is stateless; safe to reuse.
const turndown = new TurndownService({
  headingStyle: "atx", // # / ## / ### — easier to parse than setext
  bulletListMarker: "-",
  codeBlockStyle: "fenced",
  emDelimiter: "_",
});

export const docxExtractor: FileExtractor = async ({ bytes, imageSink }) => {
  // DOCX is a zip; refuse decompression bombs before mammoth inflates it.
  assertZipWithinBounds(bytes);
  // Custom image handler: upload each embedded image to S3 via the sink and
  // emit a signed asset URL as the `<img src>`. mammoth's DEFAULT inlines images
  // as base64 data URIs, which turndown would then bloat into giant
  // `![](data:…)` chunks — this intercepts before any base64 is produced. SVG is
  // skipped (not rehosted) to avoid serving inline-scriptable markup; without a
  // sink, images are dropped entirely (empty src → turndown emits nothing).
  const convertImage = imageSink
    ? mammoth.images.imgElement(async (image) => {
        if (image.contentType === "image/svg+xml") return { src: "" };
        const buffer = await image.readAsBuffer();
        const { url } = await imageSink.store({
          bytes: buffer,
          mimeType: image.contentType,
          sourceRef: "docx-embedded",
        });
        // mammoth fills `alt` from the drawing's own alt text; we only set src.
        return { src: url };
      })
    : mammoth.images.imgElement(async () => ({ src: "" }));

  const { value: html } = await mammoth.convertToHtml({ buffer: bytes }, { convertImage });
  const fullMarkdown = turndown.turndown(html).trim();

  const segments = splitByHeadings(fullMarkdown);

  const result: ExtractionResult = {
    fullMarkdown,
    pageCount: null,
    segments,
  };
  return result;
};

/**
 * Split a markdown document into segments by ATX headings. Each segment
 * carries the full heading path active at its start (e.g. `"H1 > H2"`).
 *
 * Heading stack: depth N writes to slot N-1, clears slots ≥ N. This gives
 * the right path even when documents skip levels (an H3 right after an H1
 * yields `"H1 > <empty> > H3"` — collapsed to `"H1 > H3"`).
 */
function splitByHeadings(markdown: string): ExtractedSegment[] {
  const headingRe = /^(#{1,6})\s+(.+?)\s*$/;
  const lines = markdown.split("\n");
  const stack: (string | null)[] = [null, null, null, null, null, null];

  type Bucket = { section: string | undefined; lines: string[] };
  const buckets: Bucket[] = [];
  let current: Bucket = { section: undefined, lines: [] };
  buckets.push(current);

  for (const line of lines) {
    const m = line.match(headingRe);
    if (m) {
      const depth = m[1]!.length;
      const title = m[2]!.trim();
      stack[depth - 1] = title;
      for (let i = depth; i < stack.length; i++) stack[i] = null;
      const section = stack.filter((s): s is string => Boolean(s)).join(" > ");

      // Start a new bucket for this heading and everything beneath it.
      current = { section: section || undefined, lines: [line] };
      buckets.push(current);
    } else {
      current.lines.push(line);
    }
  }

  return buckets
    .map<ExtractedSegment>((b) => ({
      markdown: b.lines.join("\n").trim(),
      section: b.section,
    }))
    .filter((s) => s.markdown.length > 0);
}

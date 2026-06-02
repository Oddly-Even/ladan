/**
 * PDF → markdown extractor backed by `unpdf` (pure JS, builds on PDF.js).
 *
 * Strategy: ask unpdf for per-page text (no merge), wrap each page as
 * `## Page N\n\n<text>` so the markdown contract is honored. Locator metadata
 * is exact — every page becomes a segment with `pageRange = String(pageNumber)`.
 * The chunker can later widen `pageRange` to spans when a chunk straddles
 * page boundaries.
 *
 * Images: when an `imageSink` is provided, each page's embedded raster images
 * are pulled via `unpdf.extractImages` (which yields raw pixel buffers),
 * encoded to PNG, uploaded to S3, and appended to that page's markdown as
 * `![](signedUrl)`. Attachment is page-level — PDF gives no reliable text↔image
 * positional link, so an image sits at the end of the page it appears on, which
 * keeps `pageRange` correct. Decorative/tiny images are skipped.
 *
 * Layout fidelity is otherwise baseline (no table reconstruction). For richer
 * extraction operators swap in a cloud parser (LlamaParse, Mistral OCR) via the
 * extractor registry — same contract, different module.
 */
import { extractImages, extractText, getDocumentProxy } from "unpdf";
import { PNG } from "pngjs";
import type {
  ExtractedSegment,
  ExtractionResult,
  FileExtractor,
  ExtractorContext,
} from "../extract";
import { logger } from "@/lib/logger";

/** Skip images whose smaller side is below this — bullet icons, rules, logos. */
const MIN_IMAGE_DIM = 64;
const MAX_IMAGES_PER_PAGE = 10;
const MAX_IMAGES_PER_DOC = 50;

export const pdfExtractor: FileExtractor = async ({ bytes, imageSink }) => {
  // unpdf accepts a Uint8Array. Buffer extends Uint8Array so this is a
  // zero-copy view; pass through directly.
  const data = new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pdf = await getDocumentProxy(data);
  const { totalPages, text } = await extractText(pdf);

  const pageTexts: string[] = Array.isArray(text) ? text : [text];

  let imageBudget = MAX_IMAGES_PER_DOC;
  const segments: ExtractedSegment[] = [];
  for (let idx = 0; idx < pageTexts.length; idx++) {
    const pageNumber = idx + 1;
    const trimmed = (pageTexts[idx] ?? "").trim();
    let markdown = trimmed
      ? `## Page ${pageNumber}\n\n${trimmed}`
      : `## Page ${pageNumber}\n\n*(no extractable text on this page)*`;

    if (imageSink && imageBudget > 0) {
      const urls = await rehostPageImages(pdf, pageNumber, imageSink, imageBudget);
      imageBudget -= urls.length;
      if (urls.length > 0) {
        markdown += "\n\n" + urls.map((u) => `![](${u})`).join("\n\n");
      }
    }

    segments.push({ markdown, pageRange: String(pageNumber) });
  }

  const result: ExtractionResult = {
    fullMarkdown: segments.map((s) => s.markdown).join("\n\n"),
    pageCount: totalPages,
    segments,
  };
  return result;
};

/** Pull, encode, and store this page's images; returns the signed asset URLs. */
async function rehostPageImages(
  pdf: Awaited<ReturnType<typeof getDocumentProxy>>,
  pageNumber: number,
  imageSink: NonNullable<ExtractorContext["imageSink"]>,
  budget: number,
): Promise<string[]> {
  let images: Awaited<ReturnType<typeof extractImages>>;
  try {
    images = await extractImages(pdf, pageNumber);
  } catch (err) {
    // Some color spaces / image masks aren't decodable by PDF.js — never fail
    // the whole ingest over one page's figures.
    logger.warn(
      { err: err instanceof Error ? err.message : String(err), pageNumber },
      "pdf image extraction failed for page; skipping its images",
    );
    return [];
  }

  const urls: string[] = [];
  for (const img of images) {
    if (urls.length >= Math.min(budget, MAX_IMAGES_PER_PAGE)) break;
    if (img.width < MIN_IMAGE_DIM || img.height < MIN_IMAGE_DIM) continue;
    try {
      const png = encodePng(img.data, img.width, img.height, img.channels);
      const { url } = await imageSink.store({
        bytes: png,
        mimeType: "image/png",
        sourceRef: `pdf:page-${pageNumber}`,
      });
      urls.push(url);
    } catch (err) {
      logger.warn(
        { err: err instanceof Error ? err.message : String(err), pageNumber },
        "pdf image encode/store failed; skipping image",
      );
    }
  }
  return urls;
}

/** Encode raw pixel data (1/3/4 channels) to a PNG buffer, expanding to RGBA. */
function encodePng(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  channels: 1 | 3 | 4,
): Buffer {
  const png = new PNG({ width, height });
  const dst = png.data; // RGBA, length width*height*4
  const pixels = width * height;
  for (let i = 0; i < pixels; i++) {
    const o = i * 4;
    if (channels === 4) {
      dst[o] = data[i * 4] ?? 0;
      dst[o + 1] = data[i * 4 + 1] ?? 0;
      dst[o + 2] = data[i * 4 + 2] ?? 0;
      dst[o + 3] = data[i * 4 + 3] ?? 255;
    } else if (channels === 3) {
      dst[o] = data[i * 3] ?? 0;
      dst[o + 1] = data[i * 3 + 1] ?? 0;
      dst[o + 2] = data[i * 3 + 2] ?? 0;
      dst[o + 3] = 255;
    } else {
      const v = data[i] ?? 0;
      dst[o] = v;
      dst[o + 1] = v;
      dst[o + 2] = v;
      dst[o + 3] = 255;
    }
  }
  return PNG.sync.write(png);
}

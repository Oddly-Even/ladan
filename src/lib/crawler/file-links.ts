import type { CheerioAPI } from "cheerio";

export type FileLink = {
  url: string;
  anchorText: string;
  mimeType: string;
};

const EXTENSION_TO_MIME: Record<string, string> = {
  ".pdf": "application/pdf",
  ".docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".doc": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  ".txt": "text/plain",
  ".md": "text/markdown",
};

export const FILE_EXCLUDE_GLOBS = Object.keys(EXTENSION_TO_MIME).map((ext) => `**/*${ext}`);

/**
 * Extract file links from a crawled page. Scoped to same-hostname only —
 * NOT seed-path scoped, because files typically live under a different path
 * hierarchy than the HTML pages (e.g. `/download/`, `/dokument/`, `/media/`).
 */
export function extractFileLinks($: CheerioAPI, pageUrl: string, seedUrl: string): FileLink[] {
  const seen = new Set<string>();
  const links: FileLink[] = [];

  let seedHostname: string;
  try {
    seedHostname = new URL(seedUrl).hostname;
  } catch {
    return links;
  }

  $("a[href]").each((_, el) => {
    const href = $(el).attr("href");
    if (!href) return;

    let resolved: URL;
    try {
      resolved = new URL(href, pageUrl);
    } catch {
      return;
    }

    if (resolved.hostname !== seedHostname) return;

    resolved.hash = "";

    const pathname = resolved.pathname.toLowerCase();
    const ext = pathname.match(/\.[a-z0-9]+$/)?.[0];
    if (!ext) return;

    const mime = EXTENSION_TO_MIME[ext];
    if (!mime) return;

    const normalized = resolved.href;
    if (seen.has(normalized)) return;

    seen.add(normalized);
    links.push({
      url: normalized,
      anchorText: filenameFromUrl(normalized),
      mimeType: mime,
    });
  });

  return links;
}

function filenameFromUrl(url: string): string {
  try {
    const last = new URL(url).pathname.split("/").filter(Boolean).pop();
    if (!last) return url;
    const decoded = decodeURIComponent(last);
    return decoded.replace(/\.[^.]+$/, "");
  } catch {
    return url;
  }
}

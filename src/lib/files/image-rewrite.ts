/**
 * Markdown image helpers shared by the extractors and the embed step.
 *
 * `rewriteMarkdownImages` rehosts inline images found in markdown — embedded
 * `data:` URIs and remote `http(s)` `<img>` references — into S3 via an
 * `ImageSink`, rewriting the `src` to our stable signed asset URL. Used by the
 * markdown extractor (DOCX goes through mammoth's `convertImage` instead, which
 * never produces a data URI in the first place).
 *
 * `embeddableText` strips image markdown down to its alt text for the embedding
 * input, so signed URLs / leftover data don't pollute vectors while the alt
 * text (a genuine semantic signal — "screenshot of the settings page") stays.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { loadConfig } from "@/lib/config";
import { logger } from "@/lib/logger";
import type { ImageSink } from "./asset-store";
import { isAssetUrl } from "./asset-url";

// ![alt](src) and ![alt](src "title"); tolerates angle-bracketed <src> and
// surrounding whitespace. `src` capture excludes spaces/parens so a trailing
// title or close-paren doesn't get swallowed.
const IMAGE_RE = /!\[([^\]]*)\]\(\s*(<[^>]*>|[^()\s]+)(\s+"[^"]*")?\s*\)/g;

const REMOTE_FETCH_TIMEOUT_MS = 10_000;

function unwrapAngle(src: string): string {
  return src.startsWith("<") && src.endsWith(">") ? src.slice(1, -1) : src;
}

/**
 * Rewrite every rehostable image reference in `markdown` to a signed asset URL.
 * Unsupported refs (relative paths, already-rehosted asset URLs) and refs that
 * fail to fetch are left untouched — a single broken image never fails ingest.
 */
export async function rewriteMarkdownImages(
  markdown: string,
  imageSink: ImageSink,
): Promise<string> {
  const matches = [...markdown.matchAll(IMAGE_RE)];
  if (matches.length === 0) return markdown;

  let out = "";
  let cursor = 0;
  for (const m of matches) {
    const start = m.index ?? 0;
    out += markdown.slice(cursor, start);
    cursor = start + m[0].length;

    const alt = m[1] ?? "";
    const rawSrc = unwrapAngle(m[2] ?? "");
    const title = m[3] ?? "";
    const stored = await tryRehost(rawSrc, alt, imageSink);
    out += stored ? `![${alt}](${stored}${title})` : m[0];
  }
  out += markdown.slice(cursor);
  return out;
}

/** Returns the rehosted URL, or null to leave the original reference in place. */
async function tryRehost(src: string, alt: string, imageSink: ImageSink): Promise<string | null> {
  if (!src || isAssetUrl(src)) return null;

  try {
    if (src.startsWith("data:")) {
      const decoded = decodeDataUri(src);
      if (!decoded) return null;
      const { url } = await imageSink.store({
        bytes: decoded.bytes,
        mimeType: decoded.mimeType,
        sourceRef: "data-uri",
      });
      return url;
    }
    if (src.startsWith("http://") || src.startsWith("https://")) {
      const fetched = await fetchRemoteImage(src);
      if (!fetched) return null;
      const { url } = await imageSink.store({
        bytes: fetched.bytes,
        mimeType: fetched.mimeType,
        sourceRef: src,
      });
      return url;
    }
  } catch (err) {
    logger.warn(
      { err: err instanceof Error ? err.message : String(err), src, alt },
      "image rehost failed; leaving original reference",
    );
  }
  return null;
}

function decodeDataUri(src: string): { bytes: Buffer; mimeType: string } | null {
  // data:[<mediatype>][;base64],<data>
  const comma = src.indexOf(",");
  if (comma < 0) return null;
  const meta = src.slice(5, comma);
  const payload = src.slice(comma + 1);
  const isBase64 = /;base64$/i.test(meta);
  const mimeType = meta.replace(/;base64$/i, "") || "application/octet-stream";
  if (!mimeType.startsWith("image/")) return null;
  const bytes = isBase64
    ? Buffer.from(payload, "base64")
    : Buffer.from(decodeURIComponent(payload));
  if (bytes.byteLength === 0) return null;
  return { bytes, mimeType };
}

/**
 * Fetch a remote image with SSRF guards (http(s) only, no private/loopback
 * targets), a timeout, an `image/*` content-type check, and a size cap. Returns
 * null on any guard failure so the caller leaves the original URL untouched.
 */
async function fetchRemoteImage(
  rawUrl: string,
): Promise<{ bytes: Buffer; mimeType: string } | null> {
  const maxBytes = loadConfig().MAX_UPLOAD_BYTES;
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") return null;
  if (await resolvesToPrivateAddress(url.hostname)) {
    logger.warn({ host: url.hostname }, "image rehost: refusing private/loopback target");
    return null;
  }

  const res = await fetch(url, {
    redirect: "error", // a redirect could escape the SSRF check
    signal: AbortSignal.timeout(REMOTE_FETCH_TIMEOUT_MS),
  });
  if (!res.ok) return null;
  const mimeType = (res.headers.get("content-type") ?? "").split(";")[0]?.trim() ?? "";
  if (!mimeType.startsWith("image/")) return null;
  const declared = Number(res.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) return null;

  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.byteLength === 0 || bytes.byteLength > maxBytes) return null;
  return { bytes, mimeType };
}

function isPrivateIp(ip: string): boolean {
  if (ip === "::1" || ip.startsWith("fe80:") || ip.startsWith("fc") || ip.startsWith("fd")) {
    return true;
  }
  const p = ip.split(".").map(Number);
  if (p.length !== 4 || p.some((n) => Number.isNaN(n))) return false;
  const [a, b] = p as [number, number, number, number];
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 169 && b === 254) return true; // link-local
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

async function resolvesToPrivateAddress(hostname: string): Promise<boolean> {
  const host = hostname.toLowerCase();
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return true;
  if (isIP(host)) return isPrivateIp(host);
  try {
    const addrs = await lookup(host, { all: true });
    return addrs.some((a) => isPrivateIp(a.address));
  } catch {
    // DNS failure → can't prove it's safe; refuse.
    return true;
  }
}

/**
 * Reduce image markdown to its alt text for embedding input. Keeps the semantic
 * signal in the alt while dropping the noisy signed URL; collapses runs of blank
 * lines left behind by image-only lines. The persisted `chunk.text` is NOT
 * touched — only the string handed to the embedder — so the inline image still
 * reaches search hosts.
 */
export function embeddableText(text: string): string {
  return text
    .replace(IMAGE_RE, (_full, alt: string) => (alt ? alt : ""))
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** One inline Markdown image reference. */
export type ImageRef = { alt: string; url: string };

/**
 * Extract every inline Markdown image (`![alt](url)`) from a string. Used to
 * mirror inline images as typed `resource_link` blocks in MCP tool results —
 * the `url` is reused verbatim so a host can dedup the typed block against the
 * inline token by exact string (or by signature-independent path).
 */
export function extractImageRefs(markdown: string): ImageRef[] {
  const out: ImageRef[] = [];
  for (const m of markdown.matchAll(IMAGE_RE)) {
    const url = unwrapAngle(m[2] ?? "");
    if (url) out.push({ alt: m[1] ?? "", url });
  }
  return out;
}

const EXT_TO_IMAGE_MIME: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
};

/**
 * Best-effort `image/*` MIME inference from a URL's path extension (query +
 * fragment stripped). Returns undefined when the type can't be determined —
 * e.g. an older extensionless asset URL — in which case the caller omits the
 * `mimeType` and the consumer relies on the served `Content-Type`.
 */
export function imageMimeFromUrl(url: string): string | undefined {
  let path = url;
  try {
    path = new URL(url).pathname;
  } catch {
    const q = url.search(/[?#]/);
    if (q >= 0) path = url.slice(0, q);
  }
  const ext = path.split(".").pop()?.toLowerCase() ?? "";
  return EXT_TO_IMAGE_MIME[ext];
}

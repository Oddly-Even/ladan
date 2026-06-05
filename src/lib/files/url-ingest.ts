/**
 * Fetch a file from a URL for MCP-driven ingestion. Used by the
 * `file_workbench_ingest_url` tool to download what a signed URL points
 * at and feed the bytes into the existing `performMcpUpload` pipeline.
 *
 * Threat model:
 *   1. SSRF: an attacker (or a confused-deputy LLM) shouldn't be able to
 *      make our server probe internal services. Block private / loopback /
 *      link-local IPs. Optional `URL_INGEST_ALLOWLIST` env restricts to a
 *      hostname allowlist.
 *   2. Size: a malicious URL could point at a multi-GB file. Check
 *      `Content-Length` from the response headers; abort the stream if it
 *      exceeds `MAX_UPLOAD_BYTES`. The check also re-runs on the actual
 *      bytes (a server can lie in headers).
 *   3. MIME: validate against the extractor registry before persisting.
 *   4. Credential leak across redirects: when the caller supplies auth
 *      `headers` (e.g. an OpenWebUI bearer to fetch `/api/v1/files/{id}/content`),
 *      they must reach ONLY the originally-addressed host. We follow redirects
 *      manually and re-send the auth headers solely on hops whose host matches
 *      the original — so a 302 to presigned object storage (different host)
 *      never carries the bearer. Relying on `fetch`'s implicit cross-origin
 *      stripping would be a silent dependency on undici internals.
 *
 * Out of scope (acceptable risk for the single-tenant deployment):
 *   - DNS rebinding (resolve at lookup-time vs fetch-time). Single-tenant,
 *     low blast radius; deferred to a later phase if needed.
 */
import { lookup } from "node:dns/promises";
import { isIPv4, isIPv6 } from "node:net";
import { loadConfig } from "@/lib/config";
import { getExtractor } from "./extractors";
import { getTabularKind } from "./tabular";

export class UrlIngestError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = "UrlIngestError";
    this.status = status;
  }
}

export type FetchedFile = {
  bytes: Buffer;
  mimeType: string;
  filename: string;
  /** Origin URL (after redirects), for logging. */
  finalUrl: string;
};

const DEFAULT_FETCH_TIMEOUT_MS = 30_000;
const MAX_REDIRECTS = 5;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

export async function fetchFileFromUrl(
  rawUrl: string,
  opts: {
    filenameHint?: string;
    timeoutMs?: number;
    /**
     * Extra request headers (e.g. `{ authorization: "Bearer …" }`) for an
     * authenticated upstream such as OpenWebUI's `/content` endpoint. Sent
     * only to the originally-addressed host — see threat-model note (4).
     */
    headers?: Record<string, string>;
  } = {},
): Promise<FetchedFile> {
  const url = await assertPublicHttpUrl(rawUrl);
  const cfg = loadConfig();
  const maxBytes = cfg.MAX_UPLOAD_BYTES;

  // One AbortController bounds the whole follow-redirects loop, not each hop.
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), opts.timeoutMs ?? DEFAULT_FETCH_TIMEOUT_MS);

  // The host the auth headers were minted for. Auth is re-sent only on hops
  // to this exact host; any cross-origin redirect (e.g. presigned S3) drops it.
  const authHost = opts.headers ? url.host : null;

  let response: Response;
  try {
    let current = url;
    for (let hop = 0; ; hop++) {
      const sendAuth = opts.headers && current.host === authHost;
      response = await fetch(current, {
        signal: controller.signal,
        redirect: "manual",
        ...(sendAuth ? { headers: opts.headers } : {}),
      });
      if (!REDIRECT_STATUSES.has(response.status)) break;
      const location = response.headers.get("location");
      if (!location) break; // a redirect status with no Location — treat as terminal
      if (hop >= MAX_REDIRECTS) {
        throw new UrlIngestError(`too many redirects (> ${MAX_REDIRECTS})`, 502);
      }
      // Resolve relative Locations against the current URL, then re-run the
      // SSRF guard on every hop (a redirect could aim at a private address).
      const next = new URL(location, current);
      current = await assertPublicHttpUrl(next.toString());
    }
  } catch (err) {
    clearTimeout(timeout);
    if (err instanceof UrlIngestError) throw err;
    if (err instanceof Error && err.name === "AbortError") {
      throw new UrlIngestError("URL fetch timed out", 504);
    }
    throw new UrlIngestError(
      `URL fetch failed: ${err instanceof Error ? err.message : String(err)}`,
      502,
    );
  }
  clearTimeout(timeout);

  if (!response.ok) {
    // Surface as much detail as the origin gave us so the operator can
    // diagnose 401/403/etc. Truncate the body so an HTML error page doesn't
    // overflow the MCP wire response.
    let bodySnippet = "";
    try {
      const text = await response.text();
      bodySnippet = text.slice(0, 500);
    } catch {
      bodySnippet = "(could not read response body)";
    }
    const wwwAuth = response.headers.get("www-authenticate");
    const serverHdr = response.headers.get("server");
    const ctype = response.headers.get("content-type");
    throw new UrlIngestError(
      `URL fetch returned HTTP ${response.status} from ${response.url || url.toString()}; ` +
        `server=${serverHdr ?? "?"}; content-type=${ctype ?? "?"}; ` +
        `www-authenticate=${wwwAuth ?? "(none)"}; body=${bodySnippet}`,
      502,
    );
  }

  // Re-check the final response's URL (after redirects) — a redirect could
  // have landed us on a private address.
  const finalUrl = response.url;
  if (finalUrl) {
    await assertPublicHttpUrl(finalUrl);
  }

  const declaredSize = Number(response.headers.get("content-length") ?? "0");
  if (declaredSize > maxBytes) {
    throw new UrlIngestError(
      `file too large: server declares ${declaredSize} bytes, max ${maxBytes}`,
      413,
    );
  }

  const filename =
    opts.filenameHint ??
    filenameFromContentDisposition(response.headers.get("content-disposition")) ??
    filenameFromUrl(url) ??
    "downloaded";

  // Trust the declared content-type, but when it's missing or the generic
  // `application/octet-stream` (OpenWebUI's `/content` serves some files that
  // way), fall back to guessing from the filename extension. The accept set
  // mirrors `persistMcpUpload`'s — text extractors AND tabular kinds — so a
  // CSV/XLSX URL isn't rejected here only to be accepted downstream.
  const declaredMime = (response.headers.get("content-type") ?? "").toLowerCase().split(";")[0]!;
  const mimeType =
    declaredMime && declaredMime !== "application/octet-stream"
      ? declaredMime
      : (guessMimeFromFilename(filename) ?? (declaredMime || "application/octet-stream"));
  if (!getExtractor(mimeType) && !getTabularKind(mimeType)) {
    throw new UrlIngestError(`unsupported content-type from URL: ${mimeType}`, 415);
  }

  const arrayBuffer = await response.arrayBuffer();
  if (arrayBuffer.byteLength > maxBytes) {
    throw new UrlIngestError(
      `file too large after download: ${arrayBuffer.byteLength} bytes, max ${maxBytes}`,
      413,
    );
  }
  if (arrayBuffer.byteLength === 0) {
    throw new UrlIngestError("URL fetch returned empty body", 400);
  }
  const bytes = Buffer.from(arrayBuffer);

  return { bytes, mimeType, filename, finalUrl: finalUrl || url.toString() };
}

/**
 * Extension → MIME for the supported ingest set, used only when the server
 * gives us no usable content-type. Kept in lockstep with the extractor
 * (`extractors/index.ts`) and tabular (`tabular/index.ts`) registries.
 */
const EXTENSION_MIME: Record<string, string> = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  md: "text/markdown",
  markdown: "text/markdown",
  txt: "text/plain",
  csv: "text/csv",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
};

function guessMimeFromFilename(filename: string): string | undefined {
  const dot = filename.lastIndexOf(".");
  if (dot < 0) return undefined;
  return EXTENSION_MIME[filename.slice(dot + 1).toLowerCase()];
}

// ---------------------------------------------------------------------------
// SSRF guard
// ---------------------------------------------------------------------------

async function assertPublicHttpUrl(raw: string): Promise<URL> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new UrlIngestError(`invalid URL: ${raw}`, 400);
  }

  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new UrlIngestError(`disallowed URL protocol: ${url.protocol}`, 400);
  }
  // Require HTTPS unless explicitly allowed (dev / local fixtures).
  if (url.protocol === "http:" && process.env.URL_INGEST_ALLOW_HTTP !== "true") {
    throw new UrlIngestError(
      "https:// required (set URL_INGEST_ALLOW_HTTP=true for dev only)",
      400,
    );
  }

  const allowlist = (process.env.URL_INGEST_ALLOWLIST ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (allowlist.length > 0 && !allowlist.includes(url.hostname.toLowerCase())) {
    throw new UrlIngestError(`URL hostname not in URL_INGEST_ALLOWLIST: ${url.hostname}`, 403);
  }

  // Resolve to a single IP and reject private / link-local / loopback.
  // `URL_INGEST_ALLOW_PRIVATE_IPS=true` skips the check — necessary for
  // dev (the playground points at the in-cluster `minio` service) and for
  // single-tenant deployments fetching from sibling services.
  if (process.env.URL_INGEST_ALLOW_PRIVATE_IPS !== "true") {
    let address: string;
    try {
      const r = await lookup(url.hostname);
      address = r.address;
    } catch (err) {
      throw new UrlIngestError(
        `DNS lookup failed for ${url.hostname}: ${err instanceof Error ? err.message : String(err)}`,
        400,
      );
    }
    if (isPrivateAddress(address)) {
      throw new UrlIngestError(
        `URL hostname ${url.hostname} resolves to non-public IP ${address}`,
        403,
      );
    }
  }
  return url;
}

function isPrivateAddress(ip: string): boolean {
  if (isIPv4(ip)) {
    const parts = ip.split(".").map((p) => Number(p));
    if (parts.length !== 4 || parts.some((p) => Number.isNaN(p))) return true;
    const [a, b] = parts as [number, number, number, number];
    if (a === 0) return true; // 0.0.0.0/8
    if (a === 10) return true; // 10.0.0.0/8
    if (a === 127) return true; // loopback
    if (a === 169 && b === 254) return true; // link-local (incl. AWS metadata)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // CGNAT 100.64.0.0/10
    return false;
  }
  if (isIPv6(ip)) {
    const lower = ip.toLowerCase();
    if (lower === "::1" || lower === "::") return true;
    if (lower.startsWith("fc") || lower.startsWith("fd")) return true; // unique local
    if (lower.startsWith("fe80")) return true; // link-local
    if (lower.startsWith("::ffff:")) {
      // IPv4-mapped IPv6 — recurse on the embedded v4.
      return isPrivateAddress(lower.slice("::ffff:".length));
    }
    return false;
  }
  return true; // unrecognized format — fail closed
}

// ---------------------------------------------------------------------------
// Filename heuristics
// ---------------------------------------------------------------------------

function filenameFromContentDisposition(header: string | null): string | undefined {
  if (!header) return undefined;
  // RFC 6266 filename / filename* — minimal parser, no encodings.
  const star = /filename\*\s*=\s*[^']*'[^']*'([^;]+)/i.exec(header);
  if (star && star[1]) {
    try {
      return decodeURIComponent(star[1].trim());
    } catch {
      // fall through
    }
  }
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(header);
  return plain?.[1]?.trim();
}

function filenameFromUrl(url: URL): string | undefined {
  const last = url.pathname.split("/").filter(Boolean).pop();
  return last ? decodeURIComponent(last) : undefined;
}

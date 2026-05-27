/**
 * Open ePlatform crawler entry point. Shape mirrors the generic
 * `runCrawl(input) → CrawlOutcome` in `../crawl-runner.ts` so
 * `processCrawlRun` can swap one for the other based on `crawl_source.crawlType`.
 *
 * Unlike the generic Crawlee path, Open ePlatform's catalog renders every
 * category + service in a single document, so this runner fetches exactly
 * one URL and emits one `CrawlPage` per discovered e-service. Each page
 * carries:
 *   - `rawText`: a markdown render of the service (chunked by the indexer).
 *   - `extraChunks`: 1–2 short per-field views (name+category, name alone)
 *     so the embedding model picks up short queries that match a single
 *     field rather than the whole concatenation.
 *   - `metadata`: the validated `OpenEplatformPageMetadata` record.
 *
 * Errors:
 *   - Non-2xx on the portal root → one `FailedUrl` with `http_error`.
 *   - Reachable but doesn't look like an Open ePlatform portal → one
 *     `FailedUrl` with `fetch_error` and a hint in `errorMessage`.
 *   - Per-service parse errors are skipped (logged), since the catalog
 *     is one big document and a broken `<li>` shouldn't sink the rest.
 */
import type { CrawlPage, FailedUrl } from "../crawl-runner";

/**
 * Dedicated outcome shape for the Open ePlatform runner. The generic
 * `CrawlOutcome` over in `../crawl-runner.ts` is counts-only (the new
 * streaming pipeline tallies per page in `onPage`), but we still need to
 * surface the parsed pages so the dispatcher in `process-run.ts` can fan
 * them through the same streaming callbacks. Eplatform never produces
 * `unchanged` outcomes — the portal HTML is replaced wholesale each
 * refresh and the indexer's content-hash short-circuit handles the
 * "nothing changed" case downstream.
 */
export type OpenEplatformOutcome = {
  ok: CrawlPage[];
  failed: FailedUrl[];
};
import { logger } from "@/lib/logger";
import {
  OPEN_EPLATFORM_PROVIDER,
  OpenEplatformPageMetadataSchema,
  type OpenEplatformPageMetadata,
} from "./types";
import { parseEservices, probePortal } from "./parser";

export type OpenEplatformRunnerInput = {
  /** The portal root URL the operator entered (e.g. https://sjalvservice.sundsvall.se). */
  seedUrl: string;
  /** Display name to copy onto every emitted page's metadata. */
  municipalityName?: string | null;
  /** Override the fetch implementation (tests inject a stub). */
  fetchImpl?: typeof fetch;
  /** HTTP request timeout in ms; default 30s, matches stellan's httpx settings. */
  timeoutMs?: number;
};

const DEFAULT_TIMEOUT_MS = 30_000;
const USER_AGENT =
  "eneo-knowledge/open-eplatform-crawler (+https://github.com/Oddly-Even/eneo-knowledge)";

export async function runOpenEplatformCrawl(
  input: OpenEplatformRunnerInput,
): Promise<OpenEplatformOutcome> {
  const log = logger.child({ runner: "open-eplatform", seed: input.seedUrl });
  const fetchImpl = input.fetchImpl ?? fetch;
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const portalUrl = normalisePortalUrl(input.seedUrl);

  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);

  let html: string;
  let httpStatus: number;
  try {
    const res = await fetchImpl(portalUrl, {
      signal: ac.signal,
      headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml" },
      redirect: "follow",
    });
    httpStatus = res.status;
    if (!res.ok) {
      const failed: FailedUrl = {
        url: portalUrl,
        status: "http_error",
        httpStatus,
        errorMessage: `portal returned HTTP ${httpStatus}`,
      };
      return { ok: [], failed: [failed] };
    }
    html = await res.text();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status: FailedUrl["status"] =
      err instanceof Error && (err.name === "AbortError" || /timeout/i.test(message))
        ? "timeout"
        : "fetch_error";
    return {
      ok: [],
      failed: [{ url: portalUrl, status, errorMessage: message }],
    };
  } finally {
    clearTimeout(timer);
  }

  const probe = probePortal(html);
  if (!probe.isOpenEplatform) {
    return {
      ok: [],
      failed: [
        {
          url: portalUrl,
          status: "fetch_error",
          errorMessage:
            "URL returned HTML but did not look like an Open ePlatform portal " +
            "(no `flowtype_` sections and no Open ePlatform / Nordic Peak hint in <meta>). " +
            `Hints found: ${probe.detectedHints.slice(0, 3).join(" | ") || "(none)"}`,
        },
      ],
    };
  }

  const parsed = parseEservices(html);
  if (parsed.length === 0) {
    log.warn({}, "Open ePlatform portal parsed cleanly but had 0 services — treating as failed");
    return {
      ok: [],
      failed: [
        {
          url: portalUrl,
          status: "fetch_error",
          errorMessage:
            "portal HTML matched Open ePlatform structure but contained 0 services. " +
            "Either the portal is empty or the parser needs an update for this deployment.",
        },
      ],
    };
  }

  const pages: CrawlPage[] = [];
  const seenUrls = new Set<string>();
  const municipalityName = input.municipalityName?.trim() || null;

  for (const svc of parsed) {
    const serviceUrl = resolveServiceUrl(portalUrl, svc.servicePath);
    // Each emitted page needs a stable, unique URL — `page.url` is UNIQUE.
    // Prefer the resolved service URL; fall back to a synthetic
    // `portalUrl#flow=<id>` so a portal with multiple services missing
    // hrefs still indexes (rare but observed during fixture capture).
    const pageUrl = serviceUrl ?? `${portalUrl}#flow=${svc.flowId ?? `synth-${pages.length}`}`;
    if (seenUrls.has(pageUrl)) continue;
    seenUrls.add(pageUrl);

    const metadata: OpenEplatformPageMetadata = OpenEplatformPageMetadataSchema.parse({
      provider: OPEN_EPLATFORM_PROVIDER,
      serviceName: svc.name,
      description: svc.description ?? "",
      category: svc.category,
      requiresLogin: svc.requiresLogin,
      isExternal: svc.isExternal,
      serviceUrl: serviceUrl,
      portalUrl,
      municipalityName,
      upstreamFlowId: svc.flowId,
      upstreamOverviewId: svc.overviewId,
    });

    pages.push({
      url: pageUrl,
      title: svc.name,
      rawText: renderServiceMarkdown(metadata),
      // The eplatform runner doesn't do conditional GETs (the catalog HTML
      // is replaced wholesale each refresh), so etag/lastModified are
      // always null — the indexer's content-hash short-circuit still
      // skips re-embedding when nothing changed.
      etag: null,
      lastModified: null,
      // No in-page document links to discover — services are self-contained
      // flows, not link hubs. Empty array keeps shape parity with the
      // generic runner so the streaming dispatcher doesn't special-case us.
      fileLinks: [],
      metadata,
      extraChunks: extraChunksFor(metadata),
    });
  }

  return { ok: pages, failed: [] };
}

/**
 * The portal URL operators paste is sometimes `https://sjalvservice.sundsvall.se`,
 * sometimes with a trailing slash, sometimes with `/`. Normalise so every
 * synthetic fragment URL we emit is stable across runs (changing it would
 * break `page.url` uniqueness on re-crawl).
 */
function normalisePortalUrl(raw: string): string {
  const u = new URL(raw);
  // Drop trailing slash on path-only-root URLs; keep deeper paths intact.
  if (u.pathname === "/" || u.pathname === "") {
    return `${u.origin}/`;
  }
  return u.toString();
}

function resolveServiceUrl(portalUrl: string, path: string | null): string | null {
  if (!path) return null;
  try {
    return new URL(path, portalUrl).toString();
  } catch {
    return null;
  }
}

/**
 * The primary chunk text. Markdown-flavoured so it reads sensibly if a
 * generic `search_knowledge` tool ever lands on this collection — and so
 * the embedding model has structure cues (`# heading`, bullet labels)
 * to weight on.
 */
function renderServiceMarkdown(m: OpenEplatformPageMetadata): string {
  const lines: string[] = [`# ${m.serviceName}`];
  if (m.category) lines.push(`Category: ${m.category}`);
  if (m.municipalityName) lines.push(`Municipality: ${m.municipalityName}`);
  lines.push(`Requires login: ${m.requiresLogin ? "yes" : "no"}`);
  if (m.isExternal) lines.push(`External service: yes`);
  if (m.description) lines.push("", m.description);
  if (m.serviceUrl) lines.push("", `Link: ${m.serviceUrl}`);
  return lines.join("\n");
}

/**
 * Per-field views. Each becomes one extra chunk after `splitText` (short
 * enough to fit in one token-budget chunk) so the embedding index gets a
 * "name + category" vector and a bare-name vector alongside the full body.
 * Improves recall on short keyword queries like "snöröjning" or
 * "ansök bygglov".
 */
function extraChunksFor(m: OpenEplatformPageMetadata): string[] {
  const chunks: string[] = [];
  if (m.category) chunks.push(`${m.category}: ${m.serviceName}`);
  chunks.push(m.serviceName);
  return chunks;
}

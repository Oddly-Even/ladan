/**
 * Sitemap discovery + loader.
 *
 * Why this no longer uses Crawlee's `Sitemap.load` / `parseSitemap`
 * over HTTP: those go through `got-scraping` whose HTTP/2 layer rejects
 * responses where the server's `:authority` includes `:443` while the
 * request URL doesn't. Every modern .se CDN-fronted host trips that
 * check, so the old loader silently returned 0 URLs on Sitevision,
 * EpiServer, and basically every site we'd want to crawl. The
 * Crawlee `CheerioCrawler` path already has a workaround
 * (`gotOptions.http2 = false` in `crawl-runner.ts`), but the sitemap
 * utility doesn't expose a hook for it. We fetch the XML ourselves
 * with native `fetch` (no got, no bug) and feed the raw bytes to
 * Crawlee's parser via `{ type: "raw", content }` — that path is
 * pure XML work and behaves correctly.
 *
 * Errors are first-class: every failure is captured into the returned
 * `SitemapLoadResult.errors` so callers can persist a `lastError`
 * record on the source and surface it in the UI. We no longer log
 * sitemap failures at debug and move on — that's how the regression
 * went unnoticed.
 *
 * Sub-sitemap state (per `<sitemap>` entry) is also returned so the
 * indexer can skip refetching unchanged sub-sitemaps on subsequent
 * runs.
 */
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { parseSitemap } from "@crawlee/utils";
import { logger } from "@/lib/logger";

const FETCH_TIMEOUT_MS = 15_000;
const HEAD_PROBE_TIMEOUT_MS = 4_000;
const USER_AGENT = "ladan/sitemap-loader (+https://github.com/Oddly-Even/ladan)";
// Cap on sub-sitemaps fetched per index. Liferay/Axiell Arena inverts
// the usual "few subs × many URLs" shape — it emits one sub-sitemap per
// layout (≈1 page each), so a single site can list hundreds. Keep this
// generous; truncation past it is logged (see parseOneSitemap).
const MAX_SUB_SITEMAPS = 1000;

/** One URL entry from a sub-sitemap. */
export type SitemapEntry = {
  url: string;
  lastmod: Date | null;
};

/** Per-sub-sitemap state — persisted on `crawl_source.sitemap_state`. */
export type SitemapSubState = {
  /** lastmod from the `<sitemap><lastmod>` in the parent index, if any. */
  lastmod: string | null;
  urlCount: number;
  /** Hash of the (url, lastmod) tuples in this sub-sitemap. */
  hash: string;
};

export type SitemapLoadError = {
  at: string;
  /** Which URL failed. May be the index URL or a sub-sitemap URL. */
  location: string;
  message: string;
};

export type SitemapLoadResult = {
  /** Concatenated entries across every successfully loaded sub-sitemap. */
  entries: SitemapEntry[];
  /** Hash over all entries — short-circuits "did anything change overall". */
  hash: string;
  /** Per-sub-sitemap state (sub-sitemap URL → state). */
  subStates: Record<string, SitemapSubState>;
  /** Errors during this load (one entry per failed URL). */
  errors: SitemapLoadError[];
  /**
   * Top-level URLs we successfully resolved (the entries from
   * `discoverSitemapLocations`). Useful for diagnostics — when this is
   * empty, the source either has no sitemap or robots.txt + HEAD probes
   * all failed.
   */
  discoveredLocations: string[];
};

/**
 * Discover sitemap URLs for a seed. Robots.txt first, then HEAD-probe
 * `/sitemap.xml`, `/sitemap_index.xml`, and `/wp-sitemap.xml`. Returns
 * the resolved sitemap URLs (not the page URLs within them).
 */
export async function discoverSitemapLocations(seedUrl: string): Promise<string[]> {
  const seedOrigin = new URL(seedUrl).origin;

  let candidates = await sitemapsFromRobots(seedOrigin);

  if (candidates.length === 0) {
    // `/wp-sitemap.xml` is WordPress core's default; it isn't always
    // advertised in robots.txt and doesn't live at `/sitemap.xml`.
    const defaults = [
      `${seedOrigin}/sitemap.xml`,
      `${seedOrigin}/sitemap_index.xml`,
      `${seedOrigin}/wp-sitemap.xml`,
    ];
    candidates = (await Promise.all(defaults.map(headExists))).flatMap((ok, i) =>
      ok && defaults[i] ? [defaults[i]] : [],
    );
  }

  return candidates;
}

/**
 * Fast "does this seed have a usable sitemap?" probe for live UI gating.
 * Discovers candidate locations, then fetches+parses only the FIRST candidate
 * to confirm it is a real sitemap (a urlset with >=1 url, or a sitemapindex
 * with >=1 sub-sitemap). Rejects the HTML soft-404 false-positive a bare HEAD
 * probe would accept. Returns false on any failure. NOT a full load — it does
 * not recurse sub-sitemaps (use `loadSitemap` for that).
 */
export async function sitemapExists(seedUrl: string): Promise<boolean> {
  const locations = await discoverSitemapLocations(seedUrl);
  const first = locations[0];
  if (!first) return false;
  try {
    const { xml } = await fetchSitemapBytes(first);
    const parsed = await parseOneSitemap(first, xml);
    return parsed.kind === "index" ? parsed.subs.length > 0 : parsed.entries.length > 0;
  } catch {
    return false;
  }
}

/**
 * Read `Sitemap:` directives from `/robots.txt` with native `fetch`.
 * Deliberately NOT Crawlee's `RobotsTxtFile.find`: that routes through
 * got-scraping, whose HTTP/2 layer hangs indefinitely on some hosts
 * (e.g. sundsvallsminnen.se) with no timeout — stalling the whole crawl
 * run before a single page is fetched. Same trap the sitemap-fetch path
 * already sidesteps. Returns [] on any failure; the caller then falls
 * back to well-known sitemap paths.
 */
async function sitemapsFromRobots(origin: string): Promise<string[]> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), HEAD_PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(`${origin}/robots.txt`, {
      signal: ac.signal,
      headers: { "user-agent": USER_AGENT, accept: "text/plain,*/*;q=0.5" },
      redirect: "follow",
    });
    if (!res.ok) return [];
    const body = await res.text();
    const out: string[] = [];
    for (const line of body.split(/\r?\n/)) {
      const m = line.match(/^\s*sitemap\s*:\s*(\S+)/i);
      if (m?.[1]) out.push(m[1].trim());
    }
    return out;
  } catch (err) {
    logger.debug({ err: String(err) }, "robots.txt unreachable during sitemap probe");
    return [];
  } finally {
    clearTimeout(timer);
  }
}

async function headExists(url: string): Promise<boolean> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), HEAD_PROBE_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      method: "HEAD",
      signal: ac.signal,
      headers: { "user-agent": USER_AGENT },
    });
    return res.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Fetch a sitemap (or any XML) over HTTP, transparently handling gzip
 * for `.xml.gz` URLs and `content-encoding: gzip` responses. Returns
 * the decoded XML string + the response URL after redirects. Throws on
 * any failure — caller wraps into `SitemapLoadError`.
 */
async function fetchSitemapBytes(url: string): Promise<{ xml: string; finalUrl: string }> {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, {
      signal: ac.signal,
      headers: { "user-agent": USER_AGENT, accept: "application/xml,text/xml,*/*;q=0.5" },
      redirect: "follow",
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
    const finalUrl = res.url || url;
    const buf = Buffer.from(await res.arrayBuffer());
    // Gzip if the URL says so OR the response is encoded that way. Some
    // CDNs strip `content-encoding` after transparent decode and serve
    // the gzipped body anyway; the `.gz` suffix is the signal.
    const ce = (res.headers.get("content-encoding") ?? "").toLowerCase();
    const looksGzipped = finalUrl.toLowerCase().endsWith(".gz") || ce === "gzip";
    if (looksGzipped) {
      try {
        return { xml: gunzipSync(buf).toString("utf8"), finalUrl };
      } catch {
        // Not actually gzipped (maybe already decoded by the runtime).
        // Fall through to treating it as plain text.
      }
    }
    return { xml: buf.toString("utf8"), finalUrl };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Parse one sitemap's XML and emit its entries. Routes to the right
 * arm depending on whether the XML is a `<sitemapindex>` (nested
 * sub-sitemaps) or a `<urlset>` (flat list). Caller handles recursion;
 * this function only walks one document.
 */
async function parseOneSitemap(
  url: string,
  xml: string,
): Promise<
  | { kind: "urlset"; entries: SitemapEntry[] }
  | { kind: "index"; subs: { loc: string; lastmod: string | null }[] }
> {
  const isIndex = /<sitemapindex\b/i.test(xml);
  if (isIndex) {
    // `parseSitemap` returns urls from any wrapped sitemap including
    // nested indices, BUT it doesn't expose the parent `<sitemap><lastmod>`
    // — we need that for the sub-sitemap-level skip. Walk the index
    // manually instead.
    const subs: { loc: string; lastmod: string | null }[] = [];
    let truncated = false;
    for (const m of xml.matchAll(/<sitemap\b[\s\S]*?<\/sitemap>/gi)) {
      if (subs.length >= MAX_SUB_SITEMAPS) {
        truncated = true;
        break;
      }
      const block = m[0];
      const rawLoc = block.match(/<loc>\s*([^<\s]+)\s*<\/loc>/i)?.[1];
      if (!rawLoc) continue;
      const loc = decodeXmlEntities(rawLoc);
      const lm = block.match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i)?.[1] ?? null;
      subs.push({ loc, lastmod: lm });
    }
    if (truncated) {
      logger.warn(
        { url, kept: subs.length, cap: MAX_SUB_SITEMAPS },
        "sitemap index exceeds MAX_SUB_SITEMAPS — remaining sub-sitemaps ignored",
      );
    }
    return { kind: "index", subs };
  }

  // Plain urlset — let Crawlee handle the XML parsing.
  const entries: SitemapEntry[] = [];
  try {
    for await (const item of parseSitemap([{ type: "raw", content: xml }])) {
      entries.push({ url: item.loc, lastmod: item.lastmod ?? null });
    }
  } catch (err) {
    // Fall back to a regex pass — the urlset is well-formed enough for
    // our needs even if Crawlee's parser stumbled on namespace quirks.
    for (const m of xml.matchAll(/<url\b[\s\S]*?<\/url>/gi)) {
      const block = m[0];
      const rawLoc = block.match(/<loc>\s*([^<\s]+)\s*<\/loc>/i)?.[1];
      if (!rawLoc) continue;
      const loc = decodeXmlEntities(rawLoc);
      const lmStr = block.match(/<lastmod>\s*([^<\s]+)\s*<\/lastmod>/i)?.[1] ?? null;
      const lm = lmStr ? safeDate(lmStr) : null;
      entries.push({ url: loc, lastmod: lm });
    }
    logger.warn(
      { url, err: err instanceof Error ? err.message : String(err), recovered: entries.length },
      "parseSitemap failed on raw content; used regex fallback",
    );
  }
  return { kind: "urlset", entries };
}

function safeDate(s: string): Date | null {
  const d = new Date(s);
  return isNaN(d.getTime()) ? null : d;
}

/**
 * Decode XML entities in text we extract with regex rather than a real
 * parser. `<loc>` values in the wild are entity-encoded — Liferay/Axiell
 * Arena sitemap-index URLs carry query strings as
 * `?p_l_id=74&amp;layoutUuid=…`. Without decoding, the literal `&amp;`
 * survives into the fetch URL, the server drops the mangled params, and
 * an Arena layout-index re-serves its root index → a spurious "nested
 * sitemap index". (The flat-urlset path is immune because it routes
 * through Crawlee's `parseSitemap`, which decodes for us.)
 *
 * Single replace pass so we never double-decode (`&amp;lt;`, the encoded
 * text "&lt;", must stay "&lt;", not collapse to "<"). Unknown or
 * out-of-range entities are left verbatim.
 */
function decodeXmlEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-zA-Z][a-zA-Z0-9]*);/g, (match, body: string) => {
    if (body[0] === "#") {
      const code =
        body[1] === "x" || body[1] === "X"
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
      if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
      try {
        return String.fromCodePoint(code);
      } catch {
        return match;
      }
    }
    switch (body) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default:
        return match;
    }
  });
}

function hashEntries(entries: SitemapEntry[]): string {
  const lines = entries.map((e) => `${e.url}\t${e.lastmod?.toISOString() ?? ""}`).sort();
  return createHash("sha256").update(lines.join("\n")).digest("hex");
}

/**
 * Load all sitemap entries for a seed, with per-sub-sitemap state and
 * structured errors. Replaces both the old `loadSitemapUrls` (plain
 * URL list) and `loadSitemapData` (URL + lastmod + index hash) — those
 * are gone in the same change so callers must move over.
 */
export async function loadSitemap(seedUrl: string): Promise<SitemapLoadResult> {
  const locations = await discoverSitemapLocations(seedUrl);
  const allEntries: SitemapEntry[] = [];
  const subStates: Record<string, SitemapSubState> = {};
  const errors: SitemapLoadError[] = [];

  const visited = new Set<string>();

  async function processOne(url: string): Promise<void> {
    if (visited.has(url)) return;
    visited.add(url);

    let fetched: { xml: string; finalUrl: string };
    try {
      fetched = await fetchSitemapBytes(url);
    } catch (err) {
      errors.push({
        at: new Date().toISOString(),
        location: url,
        message: err instanceof Error ? err.message : String(err),
      });
      return;
    }

    // Dedupe by post-redirect URL. `/sitemap.xml` commonly 301s to
    // `/wp-sitemap.xml`, so both can surface as discovered candidates and
    // resolve to the same document — process it only once.
    if (fetched.finalUrl !== url) {
      if (visited.has(fetched.finalUrl)) return;
      visited.add(fetched.finalUrl);
    }

    let parsed: Awaited<ReturnType<typeof parseOneSitemap>>;
    try {
      parsed = await parseOneSitemap(url, fetched.xml);
    } catch (err) {
      errors.push({
        at: new Date().toISOString(),
        location: url,
        message: `parse failed: ${err instanceof Error ? err.message : String(err)}`,
      });
      return;
    }

    if (parsed.kind === "urlset") {
      allEntries.push(...parsed.entries);
      subStates[url] = {
        // No parent <sitemap><lastmod> for top-level urlsets; sub-sitemap
        // skipping is a no-op here, which is correct.
        lastmod: null,
        urlCount: parsed.entries.length,
        hash: hashEntries(parsed.entries),
      };
      return;
    }

    // Index — record sub-sitemap states then recurse.
    for (const sub of parsed.subs) {
      try {
        const subFetched = await fetchSitemapBytes(sub.loc);
        const subParsed = await parseOneSitemap(sub.loc, subFetched.xml);
        if (subParsed.kind !== "urlset") {
          // Nested index — we don't expect this in practice on Swedish
          // muni sites. Record an error so the operator notices.
          errors.push({
            at: new Date().toISOString(),
            location: sub.loc,
            message: "nested sitemap index — only one level of nesting is currently supported",
          });
          continue;
        }
        allEntries.push(...subParsed.entries);
        subStates[sub.loc] = {
          lastmod: sub.lastmod,
          urlCount: subParsed.entries.length,
          hash: hashEntries(subParsed.entries),
        };
      } catch (err) {
        errors.push({
          at: new Date().toISOString(),
          location: sub.loc,
          message: err instanceof Error ? err.message : String(err),
        });
      }
    }
  }

  for (const loc of locations) await processOne(loc);

  const hash = hashEntries(allEntries);
  return {
    entries: allEntries,
    hash,
    subStates,
    errors,
    discoveredLocations: locations,
  };
}

/**
 * Extraction candidates for the fidelity harness.
 *
 * Three strategies behind one interface, so `run.ts` can diff their Markdown
 * output on identical input:
 *
 *   1. `current`            — the live production path: `extractContent()` from
 *                             src/lib/crawler/extract.ts (Readability on jsdom +
 *                             Turndown, with the cheerio noise-strip fallback).
 *   2. `readability-linkedom` — the cheap swap: the SAME algorithm and Turndown
 *                             config, but Readability runs on a linkedom document
 *                             instead of jsdom (~6x faster, ~6x less memory in
 *                             benchmarks). Kept byte-faithful to (1) so the diff
 *                             isolates the DOM-layer change, nothing else.
 *   3. `defuddle-linkedom`  — a different extractor (kepano/defuddle) that emits
 *                             Markdown directly (replaces Readability AND
 *                             Turndown), also on linkedom.
 *
 * This file is eval-only tooling — it does NOT change the production extractor.
 * It deliberately re-implements (2)'s glue here rather than touching extract.ts,
 * so adopting a winner is a separate, reviewable step.
 */
import * as cheerio from "cheerio";
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import TurndownService from "turndown";
import { Defuddle } from "defuddle/node";
import { extractContent } from "@/lib/crawler/extract";

export type ExtractionResult = {
  title: string | null;
  markdown: string;
  /** Short tag describing which internal path produced the output. */
  note: string;
};

export type Candidate = {
  id: string;
  label: string;
  run: (html: string, url: string) => ExtractionResult | Promise<ExtractionResult>;
};

// Turndown configured identically to src/lib/crawler/extract.ts so any Markdown
// difference comes from the extractor, not the HTML->Markdown step.
function makeTurndown(): TurndownService {
  const td = new TurndownService({
    headingStyle: "atx",
    bulletListMarker: "-",
    codeBlockStyle: "fenced",
    emDelimiter: "_",
  });
  td.remove(["script", "style", "noscript", "iframe"]);
  return td;
}

const READABILITY_MIN_CHARS = 200;

function toAbsoluteUrl(src: string | undefined, pageUrl: string): string | null {
  if (!src || src.startsWith("data:")) return null;
  try {
    return new URL(src, pageUrl).href;
  } catch {
    return null;
  }
}

/**
 * Mirror of extract.ts's cheerio fallback (noise strip + image absolutize +
 * Turndown). Shared by the linkedom candidate so its fallback is identical to
 * production — only the Readability DOM layer differs.
 */
function cheerioFallback(html: string, url: string, td: TurndownService): ExtractionResult {
  const $ = cheerio.load(html);
  const title = $("title").first().text().trim() || null;
  $("script, style, noscript, svg, iframe, link, meta, nav, footer, aside, header").remove();
  $("img[src]").each((_, el) => {
    const abs = toAbsoluteUrl($(el).attr("src"), url);
    if (abs) $(el).attr("src", abs);
  });
  const bodyHtml = $("body").html() ?? "";
  return { title, markdown: td.turndown(bodyHtml).trim(), note: "cheerio-fallback" };
}

/**
 * Readability on a linkedom document. linkedom's parseHTML does not take a base
 * URL, so we inject `<base href>` to match jsdom's `{ url }` behaviour — without
 * it Readability emits root-relative links (/path) instead of absolute ones,
 * which would be an unfair handicap rather than a real property of the swap.
 */
function readabilityLinkedom(html: string, url: string, td: TurndownService): ExtractionResult {
  try {
    const withBase = html.includes("<base ")
      ? html
      : html.replace(/<head([^>]*)>/i, `<head$1><base href="${url}">`);
    const { document } = parseHTML(withBase);
    const article = new Readability(document as unknown as Document).parse();
    const text = article?.textContent?.trim() ?? "";
    if (article && article.content && text.length >= READABILITY_MIN_CHARS) {
      return {
        title: article.title?.trim() || null,
        markdown: td.turndown(article.content).trim(),
        note: "readability",
      };
    }
  } catch {
    // fall through to the cheerio fallback, same as production
  }
  return cheerioFallback(html, url, td);
}

export function makeCandidates(): Candidate[] {
  const td = makeTurndown();
  return [
    {
      id: "current",
      label: "Current (Readability + jsdom + Turndown)",
      run: (html, url) => {
        const r = extractContent(html, url);
        return {
          title: r.title,
          markdown: r.markdown,
          note: r.readabilityUsed ? "readability" : "cheerio-fallback",
        };
      },
    },
    {
      id: "readability-linkedom",
      label: "Readability + linkedom + Turndown (the cheap swap)",
      run: (html, url) => readabilityLinkedom(html, url, td),
    },
    {
      id: "defuddle-linkedom",
      label: "Defuddle + linkedom (Markdown output)",
      run: async (html, url) => {
        const { document } = parseHTML(html);
        const r = await Defuddle(document as unknown as Document, url, { markdown: true });
        return {
          title: r.title?.trim() || null,
          markdown: (r.content ?? "").trim(),
          note: `defuddle (${r.wordCount ?? 0} words)`,
        };
      },
    },
  ];
}

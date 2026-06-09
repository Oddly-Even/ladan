/**
 * Extraction candidates for the fidelity harness. See README.md for what each
 * candidate is and how to read the comparison.
 *
 * The non-production candidates reuse the production extractor's exported
 * internals (`turndown`, `READABILITY_MIN_CHARS`, `cheerioFallback` from
 * src/lib/crawler/extract.ts) so the comparison can never drift from what
 * production actually does — only the DOM layer / extractor under test varies.
 */
import { Readability } from "@mozilla/readability";
import { parseHTML } from "linkedom";
import { Defuddle } from "defuddle/node";
import {
  extractContent,
  cheerioFallback,
  turndown,
  READABILITY_MIN_CHARS,
} from "@/lib/crawler/extract";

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

/**
 * Parse with linkedom such that URL resolution matches jsdom's `{ url }`
 * option: `location` gives the document a base for relative hrefs (verified:
 * Node.baseURI falls back to defaultView.location.href), and `documentURI`
 * makes Readability's hash-anchor guard (`baseURI == documentURI`) hold so
 * in-page `#anchor` links stay relative exactly as they do in production.
 */
function parseWithLocation(html: string, url: string): Document {
  const { document } = parseHTML(html, { location: new URL(url) });
  (document as { documentURI?: string }).documentURI = url;
  return document as unknown as Document;
}

/** Readability on a linkedom document, with the production fallback. */
function readabilityLinkedom(html: string, url: string): ExtractionResult {
  try {
    const article = new Readability(parseWithLocation(html, url)).parse();
    const text = article?.textContent?.trim() ?? "";
    if (article && article.content && text.length >= READABILITY_MIN_CHARS) {
      return {
        title: article.title?.trim() || null,
        markdown: turndown.turndown(article.content).trim(),
        note: "readability",
      };
    }
  } catch {
    // fall through to the production fallback, same as extractContent
  }
  const fb = cheerioFallback(html, url);
  return { title: fb.title, markdown: fb.markdown, note: "cheerio-fallback" };
}

export const candidates: Candidate[] = [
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
    run: readabilityLinkedom,
  },
  {
    id: "defuddle-linkedom",
    label: "Defuddle + linkedom (Markdown output)",
    run: async (html, url) => {
      const r = await Defuddle(parseWithLocation(html, url), url, { markdown: true });
      return {
        title: r.title?.trim() || null,
        markdown: (r.content ?? "").trim(),
        note: `defuddle (${r.wordCount ?? 0} words)`,
      };
    },
  },
];

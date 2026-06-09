# Extraction fidelity harness

Eval-only tooling to compare HTML→Markdown extraction candidates on real pages,
so we can decide whether to swap the crawler's extractor. It does **not** change
the production extractor (`src/lib/crawler/extract.ts`); it runs alternatives
beside it and writes their Markdown out for side-by-side reading.

## Why

Benchmarks showed the crawler's per-page CPU and memory cost is dominated by
`jsdom` (the DOM that `@mozilla/readability` runs on), not by Readability or
Turndown. Two alternatives look promising:

- **Readability + linkedom** — same algorithm, lighter DOM. ~6x faster and ~6x
  less memory in benchmarks, output near-identical. The cheap swap.
- **Defuddle** (`kepano/defuddle`) — a different extractor that emits Markdown
  directly and handles short/listing pages better (where Readability bails to
  our cheerio fallback), at higher CPU cost.

Speed is settled; this harness is about **output quality** — does an alternative
keep the main content, drop the nav/footer noise, and preserve links/tables?

## Candidates

| id                     | what                                                            |
| ---------------------- | --------------------------------------------------------------- |
| `current`              | live path: `extractContent()` — Readability on jsdom + Turndown |
| `readability-linkedom` | same algorithm + Turndown config, Readability on linkedom       |
| `defuddle-linkedom`    | Defuddle (Markdown output) on linkedom                          |

See `candidates.ts`. The linkedom candidate mirrors `extract.ts` exactly (same
Turndown config, same 200-char Readability threshold, same cheerio fallback) so
the diff isolates the DOM-layer change.

## Run

```sh
bun run extraction:fidelity         # compare candidates over ./fixtures
bun run extraction:fidelity:fetch   # (re)download fixtures from urls.ts
```

Outputs land in `./out` (gitignored):

- `<fixture>.compare.md` — all candidates side by side under headings.
- `<fixture>.<id>.md` — each candidate alone (for `diff` / split-pane).
- `SUMMARY.md` — table of chars/words/path/ms per fixture×candidate.

## Corpus

Fixtures (`./fixtures`, committed for offline/deterministic runs) span the real
crawl targets: municipal homepages (nav-heavy listing pages), deeper municipal
content/service pages (the RAG ingest target), and an article-shaped page. The
two ~1MB stress pages used for the perf benchmark are intentionally left out —
fidelity is about output quality, not throughput. Add pages via `urls.ts`.

## Reading the results

Word count is **not** a quality score. A higher count can mean an alternative
recovered real content Readability dropped — or that it kept boilerplate. Open
the `.compare.md` files and look for: missing main content, retained
nav/footer/cookie noise, relative vs absolute links, broken tables, and whether
`current` fell back to the cheerio path (`path=cheerio-fallback`).

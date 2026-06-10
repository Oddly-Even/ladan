---
name: crawler-enrichment
description: Use when a task involves crawler internals — detectors, enrichers, the sitemap loader, open-eplatform harvesting, the crawl runner — or the municipal-service discovery scripts and Swedish registries (municipalities, feed templates). Crawl MECHANICS live in the kravla package; Swedish PRODUCT DATA lives in Ladan. This skill states the boundary and where each piece went.
---

# Crawler mechanics live in kravla; Swedish registries live in Ladan

The crawl engine was extracted from `src/lib/crawler/**` into the MIT-licensed
[`@oddly-even/kravla`](https://github.com/Oddly-Even/kravla) package (2026-06).
The boundary is deliberate: **kravla = vendor-neutral crawl mechanics** (it
knows nothing about Swedish municipalities), **Ladan = product data + what
happens to fetched pages**.

| What                                                                                | Where it lives                                                                                                              |
| ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------- |
| Detectors, enrichers, extract, robots, sitemap, feed parsing, open-eplatform runner | kravla `packages/core/src/**`                                                                                               |
| Extraction-fidelity harness                                                         | kravla `scripts/extraction-fidelity/**`                                                                                     |
| Crawler unit/behavior tests                                                         | kravla `packages/core/**/__tests__`, `tests/`                                                                               |
| SKL municipality registry + generator                                               | Ladan `data/swedish-municipalities.json`, `src/lib/municipalities{,.client}.ts`, `scripts/update-swedish-municipalities.ts` |
| Curated feed templates (Riksdagen/SKR)                                              | Ladan `src/lib/feed-templates.ts`                                                                                           |
| Discovery scripts (`detect:municipal-services`, `scripts/detectors/`)               | Ladan `scripts/` — wrappers look up kravla detectors via `runtimeDetector(id)`                                              |

**Ladan-side invariants:**

- `src/lib/crawler-runtime.ts` — the injection seam. Every kravla call passes
  `crawlerRuntime()` (pino child logger + `userAgent: "ladan"`; the token MUST
  stay `ladan` or robots.txt matching silently changes) and `runCrawl` also
  gets `crawlerKnobs()` (the four `CRAWL_*`/`CRAWLEE_*` env vars).
- `municipalityName` for `open_eplatform` crawls is caller-supplied:
  `process-run.ts` derives it via `guessMunicipalityName` from Ladan's
  registry — kravla has no registry to guess from.
- Client components import `@/lib/municipalities.client` and
  `@/lib/feed-templates` (plain Ladan modules). Never import kravla's main
  entry from a client component — it bundles Node-only code.
- Ladan pins `cheerio` to the exact version kravla pins (crawlee compat);
  drifting splits the `CheerioAPI` types the discovery scripts pass into
  kravla detectors.

**So:** a detector, enricher, platform crawler, or sitemap/feed parsing change
is a **kravla-repo task**, then a version bump here. A registry change (new
municipality data, new feed template), a discovery-script change, or anything
Ladan does WITH crawled pages is a **Ladan task**. Cross-repo iteration:
`bun link` (see `docs/development.md` "Working on the crawler").

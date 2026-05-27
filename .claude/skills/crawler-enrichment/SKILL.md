---
name: crawler-enrichment
description: Use when editing anything under src/lib/crawler/detectors/**, src/lib/crawler/enrichers/**, src/lib/crawler/open-eplatform/**, or scripts/detectors/**, or when adding a per-page metadata extractor, a platform detector, a specialized crawler, or a municipal-service discovery wrapper. Captures the detector + enricher contracts (`page.metadata`, `extraChunks`, `page_platform`), the runtime-vs-discovery split, and the empirical-markup discipline (don't trust the templates — verify the recon).
---

# Crawler enrichment + service detection

Three layers feed each other:

| Layer                    | Lives in                                            | Runtime / one-shot | What it does                                                                                                                                                            |
| ------------------------ | --------------------------------------------------- | ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Detectors**            | `src/lib/crawler/detectors/`                        | runtime            | run on every page Crawlee fetches; matches mirror into `page_platform`; identify Sitevision, EpiServer, Open ePlatform, Netpublicator, Infracontrol, library catalog, … |
| **Discovery wrappers**   | `scripts/detectors/`                                | one-shot script    | wrap each runtime detector with `candidateUrls(muni)` for pre-crawl SKL-registry probes; meta-detector surfaces unidentified shared fingerprints                        |
| **Enrichers**            | `src/lib/crawler/enrichers/`                        | runtime            | for each page, pull structured signal from `<head>`, JSON-LD, and Sitevision portlets into `page.metadata` + `extraChunks`                                              |
| **Specialized crawlers** | `src/lib/crawler/<platform>/` (e.g. open-eplatform) | runtime            | when a platform has a structured catalog it gets its own runner; the dispatch lives in `process-run.ts` and gates on `crawl_source.crawlType`                           |

The loop: meta-detector clusters (from the discovery script) expose unknown shared markers → write a runtime detector to name it → if the platform also has stable per-page markup, write a runtime enricher → next crawl picks up both. The library detector got a 6-muni boost exactly this way: `axiell.com` surfaced as an unidentified script-host before we added the detector.

---

## The metadata + extraChunks contract

`CrawlPage` (in `src/lib/crawler/crawl-runner.ts`) has two enrichment slots already wired all the way through to embedding:

- **`metadata: Record<string, unknown> | null`** — persisted verbatim into the `page.metadata` jsonb column. The search service exposes it via `RawSearchHit.page_metadata`, so any new MCP tool can project richer responses without re-fetching.
- **`extraChunks?: string[]`** — each string goes through `splitText` and is embedded alongside `rawText`. Use for short per-field views (contact line, FAQ Q/A, "category: name") that improve recall on short queries.

### Namespacing rule (non-negotiable)

Each enricher owns one top-level metadata key. Flat collisions are not handled; the merge is shallow.

| Enricher / source       | Owns key                                                                   |
| ----------------------- | -------------------------------------------------------------------------- |
| `head-meta`             | `canonicalUrl`, `og`, `article`, `dcterms`, `pageId`, `keywords`, `robots` |
| `json-ld`               | `jsonLd`                                                                   |
| `sitevision-portlets`   | `sitevision`                                                               |
| `open-eplatform` runner | `provider`, plus the OE-specific fields                                    |

If two enrichers can produce overlapping data (e.g. `head-meta.article.publishedAt` from `<meta>` and `json-ld.jsonLd.article.publishedAt` from a NewsArticle node), keep them in separate namespaces — consumers can pick.

### Provider tagging (`metadata.provider`) is reserved

Open ePlatform sets `metadata.provider = "open_eplatform"` and `isOpenEplatformMetadata` in `src/lib/crawler/open-eplatform/types.ts` guards on it. The `search_eservices` tool refuses pages that don't match. **Generic enrichers must NEVER set `metadata.provider`** — they'd false-positive the guard and corrupt the e-services tool. New specialized runners that want their own structured search tool should pick a distinct `provider` value AND ship a matching `isXMetadata` guard alongside their tool.

---

## Adding an enricher

```ts
// src/lib/crawler/enrichers/<id>.ts
import type { Enricher, Enrichment } from "./types";

const enricher: Enricher = {
  id: "<id>",
  enrich({ $, url }) {
    // Cheap self-gate first — bail before walking the DOM if the page
    // can't possibly carry your platform's markup. Costs ~µs, saves ms
    // across a full crawl.
    if ($('[class*="my-marker-"]').length === 0) return null;

    const metadata: Record<string, unknown> = {};
    const extraChunks: string[] = [];
    // ...extract...
    if (Object.keys(metadata).length === 0 && extraChunks.length === 0) return null;
    const out: Enrichment = { metadata: { myNamespace: metadata }, extraChunks };
    return out;
  },
};
export default enricher;
```

Then register in `src/lib/crawler/enrichers/index.ts`'s `ENRICHERS` array. The pipeline:

- Calls every registered enricher (order doesn't matter — namespacing prevents collisions).
- Shallow-merges metadata, dedupes + caps extraChunks (40 × 800 chars).
- Caps total metadata at 16 KB by dropping the largest top-level key first if needed.
- Swallows enricher exceptions — never throws into the crawl path, but **don't** rely on that: handle malformed input explicitly.

### Self-gating selectors that work

```ts
// Sitevision: any sv-*-portlet OR contact-app wrapper
$('[class*="sv-"][class*="-portlet"]').length > 0;
$('div.contact[data-cid], [class^="sv-contact"]').length > 0;

// JSON-LD presence
$('script[type="application/ld+json"]').length > 0;

// EpiServer (sparse signal — usually just <meta name="pageid">)
$('meta[name="pageid"]').length > 0;
```

### Tests live in `__tests__/<id>.test.ts`

Fixture-based, no network. The pipeline integration test in `__tests__/index.test.ts` covers cross-enricher merge + cap behaviour — extend it when you add a new namespace.

---

## Adding a detector

Two files: the **runtime** logic + the **discovery-wrapper** that adds `candidateUrls`. Same logic runs in both places, so the crawl-runtime hook in `crawl-runner.ts` and the standalone script see identical matches.

### 1. Runtime detector — `src/lib/crawler/detectors/<id>.ts`

```ts
import type { Detector } from "./types";

const detector: Detector = {
  id: "<id>",
  name: "Human-readable name",
  description: "One sentence — appears in operator UI and the discovery report header.",
  detect({ $, url, finalUrl, headers }) {
    // Run cheaply over the loaded cheerio + URL + headers. Return null
    // when no match. Confidence: "high" = unambiguous fingerprint
    // (literal generator string, vendor host in URL/redirect); "low" =
    // circumstantial (ASP.NET alone, generic CMS class prefix).
    return null;
  },
};
export default detector;
```

Register in `src/lib/crawler/detectors/index.ts` `DETECTORS` array.

### 2. Discovery wrapper — `scripts/detectors/<id>.ts`

```ts
import runtime from "../../src/lib/crawler/detectors/<id>";
import type { ScriptDetector } from "./types";

const detector: ScriptDetector = {
  ...runtime,
  candidateUrls(muni) {
    if (!muni.domain) return [];
    // URLs the discovery script probes for THIS detector. On a live
    // crawl this isn't needed — Crawlee provides URLs via link
    // traversal. Most paths/subdomains 404 on most munis; the runner
    // returns null and the detector moves on.
    return [`https://www.${muni.domain}`, `https://special.${muni.domain}`];
  },
};
export default detector;
```

Register in `scripts/detectors/index.ts`.

### Detector tips

- **No fetching inside `detect()`** — input is already loaded. Adding ad-hoc fetches breaks the contract (crawler runtime calls millions of times) and the script's URL dedupe.
- **Look at outbound link hosts, not just muni subdomains** — many vendor portals (Netpublicator, Varbi, Infracontrol) live on third-party hosts linked from a content page.
- **Use the meta-detector output before guessing class names.** Run a 30-muni discovery scan, look at `data/detection/report.md` → "Meta-detector: shared fingerprints" → real markers appear there with counts. The library detector picked up `axiell.com` only after the meta report pointed at it.

## Detection results land in `page_platform`

The indexer's `upsertPagePlatforms` mirrors each successful page's detector matches into a row per (page_id, detector_id):

| Column          | Notes                                            |
| --------------- | ------------------------------------------------ |
| `page_id`       | FK to `page`, cascade delete                     |
| `detector_id`   | TEXT, matches `Detector.id` in code              |
| `confidence`    | `"high"` / `"low"`                               |
| `evidence`      | jsonb `{ evidence: string[], metadata?: {...} }` |
| `first_seen_at` | preserved across re-crawls                       |
| `last_seen_at`  | refreshed every crawl                            |

Stale matches (detector that fired previously but not this run) get DELETEd in the same call so the table always reflects current state. Composite PK on `(page_id, detector_id)`; index on `detector_id` for "show every page that runs X" rollups.

---

## Don't trust markup assumptions — verify the recon

Templates-knowledge is wrong often enough to bite. Recent examples from the real-page recon:

| What I assumed                                                        | What's actually true                                                                                                                                    |
| --------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sv-faq-portlet` exists on Sitevision                                 | Doesn't. FAQs are implemented ad-hoc via `sv-html-portlet`. There is no clean extractor.                                                                |
| `sv-archive-portlet` flags an archive listing page                    | It's a sidebar **widget** in the global layout. Fires on every page, useless as a page-type marker.                                                     |
| EpiServer exposes `data-epi-content-area` on public pages             | Only in the admin UI. Public pages give us almost nothing structured — just canonical + `<meta name="pageid">` + basic OG.                              |
| Contact card `<br>`-separated address renders correctly via `.text()` | Cheerio glues lines together: `"Arboga kommunBox 45732 21 Arboga"`. Use a `<br>`-to-whitespace normalizer (`collapseText` in `sitevision-portlets.ts`). |
| Sitevision emits `<meta name="generator">`                            | It doesn't. Detector relies on `sv-*-portlet` class presence. Pages where `generator=Sitevision…` _does_ appear turned out to be WordPress hybrids.     |

Before writing a new selector, fetch a handful of real pages and inspect them — see the recon pattern in commits / `/tmp/recon.ts` scaffolding. Two munis per platform is the minimum sample; six is comfortable.

---

## Verification commands

```sh
# Full muni scan (slow — 290 munis × ~5 URLs each)
docker exec ladan-dev bash -lc "cd /workspace && bun run detect:municipal-services"

# Smoke / iteration (fast — pick 20–30 munis)
docker exec ladan-dev bash -lc "cd /workspace && bun run detect:municipal-services -- --limit 30 --meta-support 3"

# Specific munis only
docker exec ladan-dev bash -lc "cd /workspace && bun run detect:municipal-services -- --only sundsvall,ale,boras"

# Just typecheck / lint / test the enrichers
docker exec ladan-dev bash -lc "cd /workspace && bun run typecheck"
docker exec ladan-dev bash -lc "cd /workspace && bun run test -- src/lib/crawler/enrichers"
```

Detection output lands in `data/detection/{report.json, report.md, unidentified.json}`. The `report.md` "Meta-detector: shared fingerprints" section is the place to look for new platform candidates — rank is by unmatched-muni support, so rows at the top are the strongest leads.

---

## When to write a runner vs an enricher

| Symptom                                                                                                                                              | Build                                                                                                                          |
| ---------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| The platform has a single catalog page that renders many structured records (e.g. Open ePlatform's `flowtype_` sections enumerating every e-service) | A **specialized runner** under `src/lib/crawler/<platform>/`, dispatched via `crawl_source.crawlType`                          |
| Pages have generic content + sprinkled structured markup (contact cards, FAQ JSON-LD, article frontmatter) that the generic runner already fetches   | An **enricher** — cheaper, no new dispatch, applies to every crawl                                                             |
| The platform is a vendor portal linked from the muni site (Netpublicator, Infracontrol)                                                              | A **detector** to map prevalence; runner only if its content is high-value AND has a stable structure worth dedicated handling |

Don't build a specialized runner when an enricher would do — the dispatch surface in `process-run.ts` is small and we want to keep it that way.

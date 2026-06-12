/**
 * Crawl-preset entries of the source catalog — web document corpora from
 * Swedish authorities, ready to add as ordinary crawl sources. A preset only
 * PREFILLS the add-source form (seed URL, crawl type, depth, scope); the
 * operator still reviews and confirms, and the result is a normal
 * `crawl_source` row with no special behavior.
 *
 * Only verified seed URLs are listed (same rule as the feed entries): confirm
 * the page exists and that a path-prefix crawl from it covers the corpus
 * before appending a row.
 */
import type { CrawlCatalogEntry } from "./types";

export const CRAWL_CATALOG: readonly CrawlCatalogEntry[] = [
  {
    id: "boverket-pbl-kunskapsbanken",
    kind: "crawl",
    provider: "Boverket",
    label: "Boverket – PBL kunskapsbanken",
    description:
      "Boverkets handbok till plan- och bygglagen: vägledning om planering, lov, byggande och tillsyn.",
    sectors: ["bygg", "kommun"],
    seedUrl: "https://www.boverket.se/sv/PBL-kunskapsbanken/",
    crawlType: "crawl",
    depth: 4,
    crawlScope: "path_prefix",
  },
  {
    id: "boverket-byggregler",
    kind: "crawl",
    provider: "Boverket",
    label: "Boverket – Regler om byggande (BBR)",
    description:
      "Boverkets byggregler och byggregelsystemet: föreskrifter och allmänna råd om tekniska egenskapskrav.",
    sectors: ["bygg", "kommun"],
    seedUrl: "https://www.boverket.se/sv/PBL-kunskapsbanken/regler-om-byggande/",
    crawlType: "crawl",
    depth: 4,
    crawlScope: "path_prefix",
  },
  {
    id: "skolverket-undervisning",
    kind: "crawl",
    provider: "Skolverket",
    label: "Skolverket – Läroplaner och kursplaner",
    description:
      "Skolverkets styrdokument per skolform: läroplaner, kurs- och ämnesplaner, timplaner och yrkespaket.",
    sectors: ["utbildning"],
    seedUrl: "https://www.skolverket.se/undervisning",
    crawlType: "crawl",
    depth: 4,
    crawlScope: "path_prefix",
  },
];

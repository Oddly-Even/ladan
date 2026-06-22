/**
 * Source catalog (källkatalog) types — the curated registry of Swedish
 * open-data sources an operator can add without hunting for URLs. Pure data,
 * client-importable (the add-source dialog bundles it).
 *
 * One catalog, three entry kinds, each landing on an EXISTING ingestion
 * primitive — the catalog never adds machinery, only verified configuration:
 *   - `feed`  → a `crawlType: "feed"` source (RSS/Atom polling)
 *   - `crawl` → a `crawlType: "crawl" | "sitemap"` source (web document corpus)
 *   - `dataset` → a scheduled API pull landing tabular files in a collection
 *     (arrives with the dataset-pull connector)
 *
 * Sectors keep the catalog opt-in: nothing is preloaded anywhere — the
 * operator browses the catalog inside the add-source flow and filters by the
 * sector that matches their organization (Ladan serves any agency, not only
 * municipalities), so a school authority never wades through byggregler.
 */
import type { z } from "zod";
import type { AuthorityTier } from "@/lib/authority/tiers";
import type { CrawlScopeSchema, CrawlTypeSchema } from "@/lib/schemas/crawl-source";

export const CATALOG_SECTORS = ["nationell", "kommun", "utbildning", "bygg"] as const;
export type CatalogSector = (typeof CATALOG_SECTORS)[number];

type CatalogEntryBase = {
  /** Stable id, used as the picker key. */
  id: string;
  /** Grouping label shown to the operator (e.g. "Riksdagen", "Boverket"). */
  provider: string;
  /** Display name; also used as the friendly source name on create. */
  label: string;
  /** One-line description of what the source carries. */
  description: string;
  /**
   * Sector tags for opt-in filtering. Content classification, not UI chrome —
   * the sector display names live in the message catalogs.
   */
  sectors: readonly CatalogSector[];
  /**
   * Provenance / integrity tier seeded onto the installed source's
   * `data_source.authority_tier` (see `src/lib/authority/tiers.ts`). Omit for
   * sources whose authority is not inherently elevated — they fall through to
   * the per-kind default and the operator can raise them later.
   */
  authority?: AuthorityTier;
};

export type FeedCatalogEntry = CatalogEntryBase & {
  kind: "feed";
  /**
   * The RSS/Atom feed URL, or a page URL whose `<link rel="alternate">`
   * autodiscovers one (resolved at fetch time by the feed runner).
   */
  feedUrl: string;
};

export type CrawlCatalogEntry = CatalogEntryBase & {
  kind: "crawl";
  /** Verified seed URL the crawl starts from. */
  seedUrl: string;
  crawlType: Extract<z.infer<typeof CrawlTypeSchema>, "crawl" | "sitemap">;
  depth: number;
  crawlScope: z.infer<typeof CrawlScopeSchema>;
};

export const DATASET_PROVIDER_IDS = ["kolada", "scb", "socialstyrelsen"] as const;
export type DatasetProviderId = (typeof DATASET_PROVIDER_IDS)[number];

export type DatasetCatalogEntry = CatalogEntryBase & {
  kind: "dataset";
  /** `DatasetProvider` registry id (see `src/lib/source-catalog/providers/`). */
  providerId: DatasetProviderId;
};

export type CatalogEntry = FeedCatalogEntry | CrawlCatalogEntry | DatasetCatalogEntry;

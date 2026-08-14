/**
 * Source catalog (källkatalog) — the curated registry of open-data sources an
 * operator can install without hunting for URLs.
 *
 * This barrel is the CLIENT-SAFE half: the entry shapes, the sector list, and
 * the in-repo builtin arrays. It deliberately does NOT re-export the DB
 * readers — those live in `./store` (server-only) because the catalog now lives
 * in `catalog_entry`, where a distributable bundle can own rows. A client
 * component takes entries as props from a server component.
 */
export { SOURCE_CATALOG } from "./builtin";
export { CATALOG_SECTORS } from "./types";
export type {
  CatalogEntry,
  CatalogSector,
  CrawlCatalogEntry,
  DatasetCatalogEntry,
  DatasetProviderId,
  FeedCatalogEntry,
} from "./types";

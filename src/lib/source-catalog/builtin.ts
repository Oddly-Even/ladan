/**
 * The BUILTIN source catalog as authored in the repo — the three arrays joined
 * in one list. Pure data, no DB, client-importable.
 *
 * At runtime nothing reads this directly: `syncBuiltinCatalogEntries` reconciles
 * it into `catalog_entry` on every `db:migrate` and readers go through
 * `./store`. It stays here as the authoring surface (adding an entry is a
 * one-line array edit), as the air-gapped seed, and as the input CI builds the
 * `se.oddlyeven.kommun` bundle from.
 */
import { FEED_CATALOG } from "./feeds";
import { CRAWL_CATALOG } from "./crawls";
import { DATASET_CATALOG } from "./datasets";
import type { CatalogEntry } from "./types";

export const SOURCE_CATALOG: readonly CatalogEntry[] = [
  ...FEED_CATALOG,
  ...CRAWL_CATALOG,
  ...DATASET_CATALOG,
];

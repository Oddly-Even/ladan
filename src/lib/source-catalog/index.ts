/**
 * Source catalog (källkatalog) — the curated registry of Swedish open-data
 * sources, successor of the old feed-only `feed-templates` module. The
 * add-source dialog imports this directly (pure data + string matching, no
 * server-only deps); the management MCP registry projects it as
 * `list_feed_templates` (wire-compatible) and `list_source_catalog`.
 */
import { FEED_CATALOG } from "./feeds";
import { CRAWL_CATALOG } from "./crawls";
import { DATASET_CATALOG } from "./datasets";
import type { CatalogEntry, CatalogSector, FeedCatalogEntry } from "./types";

export { CATALOG_SECTORS } from "./types";
export type {
  CatalogEntry,
  CatalogSector,
  CrawlCatalogEntry,
  DatasetCatalogEntry,
  FeedCatalogEntry,
} from "./types";

export const SOURCE_CATALOG: readonly CatalogEntry[] = [
  ...FEED_CATALOG,
  ...CRAWL_CATALOG,
  ...DATASET_CATALOG,
];

export function listCatalogEntries(filter?: {
  kind?: CatalogEntry["kind"];
  sector?: CatalogSector;
}): CatalogEntry[] {
  return SOURCE_CATALOG.filter(
    (e) =>
      (filter?.kind === undefined || e.kind === filter.kind) &&
      (filter?.sector === undefined || e.sectors.includes(filter.sector)),
  );
}

/**
 * The feed slice in the legacy `FeedTemplate` shape — keeps the management
 * `list_feed_templates` op wire-compatible.
 */
export type FeedTemplate = Pick<
  FeedCatalogEntry,
  "id" | "provider" | "label" | "description" | "feedUrl"
>;

export function listFeedTemplates(): FeedTemplate[] {
  return FEED_CATALOG.map(({ id, provider, label, description, feedUrl }) => ({
    id,
    provider,
    label,
    description,
    feedUrl,
  }));
}

/** Normalize a URL for equality: lowercased host, no trailing slash on path. */
function normalizeUrl(raw: string): string | null {
  try {
    const u = new URL(raw);
    u.hostname = u.hostname.toLowerCase();
    if (u.pathname.length > 1 && u.pathname.endsWith("/")) {
      u.pathname = u.pathname.slice(0, -1);
    }
    return u.href;
  } catch {
    return null;
  }
}

/**
 * Match a pasted URL back to a catalog entry so the picker stays in sync when
 * the operator types a known URL directly. Returns null on no match.
 */
export function findCatalogEntryByUrl(url: string): CatalogEntry | null {
  const target = normalizeUrl(url);
  if (!target) return null;
  return (
    SOURCE_CATALOG.find((e) => {
      if (e.kind === "dataset") return false; // no URL identity — API-backed
      return normalizeUrl(e.kind === "feed" ? e.feedUrl : e.seedUrl) === target;
    }) ?? null
  );
}

/** Feed-only URL match (the feed picker's reverse lookup). */
export function findFeedTemplateByUrl(url: string): FeedCatalogEntry | null {
  const hit = findCatalogEntryByUrl(url);
  return hit?.kind === "feed" ? hit : null;
}

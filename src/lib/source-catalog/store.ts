/**
 * DB-backed source catalog — reads `catalog_entry`, the externalized form of
 * the in-repo arrays. Server-only (it imports the DB client); client components
 * take entries as props from a server component, and `./types` stays the
 * client-safe import for the shapes.
 *
 * The repo remains the source of truth for BUILTIN content: `./sync` reconciles
 * the arrays into the table on every `db:migrate`, so adding an entry upstream
 * is still a one-line array edit and an air-gapped install needs no extra step.
 * Rows exist so a distributable bundle can own catalog entries at the same grain.
 */
import { asc, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { catalogEntry } from "@/lib/db/schema";
import type {
  CatalogEntry,
  CatalogSector,
  CrawlCatalogEntry,
  DatasetCatalogEntry,
  FeedCatalogEntry,
} from "./types";

/** One `catalog_entry` row as selected — the column union before narrowing. */
type CatalogEntryRow = typeof catalogEntry.$inferSelect;

/**
 * Row → the discriminated `CatalogEntry`. The CHECK constraint guarantees the
 * on-kind columns are present, so the assertions here are load-bearing only if
 * someone writes around it.
 */
function toEntry(row: CatalogEntryRow): CatalogEntry {
  const base = {
    id: row.id,
    provider: row.provider,
    label: row.label,
    description: row.description,
    sectors: row.sectors,
    ...(row.authority ? { authority: row.authority } : {}),
  };
  switch (row.kind) {
    case "feed":
      return { ...base, kind: "feed", feedUrl: row.feedUrl! } satisfies FeedCatalogEntry;
    case "crawl":
      return {
        ...base,
        kind: "crawl",
        seedUrl: row.seedUrl!,
        crawlType: row.crawlType!,
        depth: row.depth!,
        crawlScope: row.crawlScope!,
      } satisfies CrawlCatalogEntry;
    case "dataset":
      return {
        ...base,
        kind: "dataset",
        providerId: row.providerId!,
      } satisfies DatasetCatalogEntry;
  }
}

/** The catalog in authoring order, optionally filtered by kind and/or sector. */
export async function listCatalogEntries(filter?: {
  kind?: CatalogEntry["kind"];
  sector?: CatalogSector;
}): Promise<CatalogEntry[]> {
  const rows = await db
    .select()
    .from(catalogEntry)
    .where(filter?.kind ? eq(catalogEntry.kind, filter.kind) : undefined)
    .orderBy(asc(catalogEntry.position), asc(catalogEntry.id));
  return rows
    .map(toEntry)
    .filter((e) => filter?.sector === undefined || e.sectors.includes(filter.sector));
}

/** One entry by id, or null. */
export async function loadCatalogEntry(id: string): Promise<CatalogEntry | null> {
  const [row] = await db.select().from(catalogEntry).where(eq(catalogEntry.id, id)).limit(1);
  return row ? toEntry(row) : null;
}

/** Several entries by id, keyed for lookup. Missing ids are simply absent. */
export async function loadCatalogEntries(ids: string[]): Promise<Map<string, CatalogEntry>> {
  if (ids.length === 0) return new Map();
  const rows = await db.select().from(catalogEntry).where(inArray(catalogEntry.id, ids));
  return new Map(rows.map((r) => [r.id, toEntry(r)] as const));
}

/**
 * The feed slice in the legacy `FeedTemplate` shape — keeps the management
 * `list_feed_templates` op wire-compatible.
 */
export type FeedTemplate = Pick<
  FeedCatalogEntry,
  "id" | "provider" | "label" | "description" | "feedUrl"
>;

export async function listFeedTemplates(): Promise<FeedTemplate[]> {
  const entries = await listCatalogEntries({ kind: "feed" });
  return entries
    .filter((e): e is FeedCatalogEntry => e.kind === "feed")
    .map(({ id, provider, label, description, feedUrl }) => ({
      id,
      provider,
      label,
      description,
      feedUrl,
    }));
}

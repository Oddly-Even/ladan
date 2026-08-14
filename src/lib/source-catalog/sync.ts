/**
 * Reconcile `catalog_entry` with the BUILTIN arrays in the repo. Kept apart from
 * `./store` on purpose: this module must NOT import `@/lib/db/client`, because
 * `bun run db:migrate` runs it with a bare drizzle handle and only
 * `DATABASE_URL` set — pulling in the app client would drag the whole config
 * validator into the migration step.
 *
 * Running it after every migration is what keeps the repo the source of truth
 * for builtin content: adding a catalog entry stays a one-line array edit, and
 * an air-gapped install seeds itself.
 */
import { and, eq, notInArray, sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import { catalogEntry } from "@/lib/db/schema";
import { SOURCE_CATALOG } from "./builtin";
import type { CatalogEntry } from "./types";

/** A `catalog_entry` row projected from an in-repo entry. Also the bundle export shape. */
export function entryToRow(entry: CatalogEntry, position: number) {
  return {
    id: entry.id,
    kind: entry.kind,
    position,
    provider: entry.provider,
    label: entry.label,
    description: entry.description,
    sectors: [...entry.sectors],
    authority: entry.authority ?? null,
    feedUrl: entry.kind === "feed" ? entry.feedUrl : null,
    seedUrl: entry.kind === "crawl" ? entry.seedUrl : null,
    crawlType: entry.kind === "crawl" ? entry.crawlType : null,
    depth: entry.kind === "crawl" ? entry.depth : null,
    crawlScope: entry.kind === "crawl" ? entry.crawlScope : null,
    providerId: entry.kind === "dataset" ? entry.providerId : null,
  };
}

/** `excluded.<column>` — the proposed row inside an ON CONFLICT DO UPDATE. */
function excluded(column: string) {
  return sql.raw(`excluded."${column}"`);
}

/**
 * The db surface the sync needs, structurally — `insert`/`delete` are generic
 * over the table and carry no schema generic, so both the app client (typed
 * against the full schema) and the migration script's bare handle satisfy it.
 */
export type CatalogSyncHandle = Pick<
  PostgresJsDatabase<Record<string, never>>,
  "insert" | "delete"
>;

/**
 * Upsert every builtin entry and drop rows whose id no longer exists upstream.
 * `handle` is any drizzle Postgres database — the app client or the migration
 * script's own connection.
 */
export async function syncBuiltinCatalogEntries(
  handle: CatalogSyncHandle,
): Promise<{ upserted: number; removed: number }> {
  const rows = SOURCE_CATALOG.map((entry, position) => entryToRow(entry, position));
  await handle
    .insert(catalogEntry)
    .values(rows)
    .onConflictDoUpdate({
      target: catalogEntry.id,
      set: {
        kind: excluded("kind"),
        position: excluded("position"),
        provider: excluded("provider"),
        label: excluded("label"),
        description: excluded("description"),
        sectors: excluded("sectors"),
        authority: excluded("authority"),
        feedUrl: excluded("feed_url"),
        seedUrl: excluded("seed_url"),
        crawlType: excluded("crawl_type"),
        depth: excluded("depth"),
        crawlScope: excluded("crawl_scope"),
        providerId: excluded("provider_id"),
        updatedAt: new Date(),
      },
      // A row a bundle has claimed is no longer ours to rewrite, even though its
      // id is still in the arrays. The claim transfers ownership for good.
      setWhere: eq(catalogEntry.source, "builtin"),
    });
  // Only BUILTIN rows are swept. A bundle-owned entry is the bundle's to remove;
  // an entry a bundle claimed from the builtin set is likewise left alone, which
  // is what makes the claim a real ownership transfer rather than a lease.
  const stale = await handle
    .delete(catalogEntry)
    .where(
      and(
        eq(catalogEntry.source, "builtin"),
        notInArray(
          catalogEntry.id,
          rows.map((r) => r.id),
        ),
      ),
    )
    .returning({ id: catalogEntry.id });
  return { upserted: rows.length, removed: stale.length };
}

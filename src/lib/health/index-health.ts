/**
 * Index-health snapshot: per-collection state of the Tier-2 derived search
 * tables (one per page type) that back MCP search. Surfaces what's actually
 * materialized so the operator can spot a collection whose index is missing or
 * stale and trigger a reconcile.
 */
import { eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, embeddingModel } from "@/lib/db/schema";
import {
  derivedTableName,
  tableExists,
  PAGE_TYPES,
  type PageType,
} from "@/lib/db/chunk-embedding-tables";

export type IndexHealthType = { type: PageType; exists: boolean; rowCount: number };

export type IndexHealthRow = {
  collectionId: string;
  slug: string;
  name: string;
  modelName: string;
  dim: number;
  types: IndexHealthType[];
  indexedChunks: number;
};

export async function loadIndexHealth(): Promise<IndexHealthRow[]> {
  const cols = await db
    .select({
      id: collection.id,
      slug: collection.slug,
      name: collection.name,
      modelKey: embeddingModel.seq,
      dim: embeddingModel.dim,
      modelName: embeddingModel.modelName,
    })
    .from(collection)
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .orderBy(collection.slug);

  const rows: IndexHealthRow[] = [];
  for (const c of cols) {
    const types: IndexHealthType[] = [];
    let total = 0;
    for (const type of PAGE_TYPES) {
      const name = derivedTableName({ collectionId: c.id, modelKey: c.modelKey, dim: c.dim, type });
      const exists = await tableExists(name);
      let rowCount = 0;
      if (exists) {
        const r = await db.execute(sql`SELECT count(*)::int AS n FROM ${sql.raw(`"${name}"`)}`);
        rowCount = (r[0] as { n: number }).n;
        total += rowCount;
      }
      types.push({ type, exists, rowCount });
    }
    rows.push({
      collectionId: c.id,
      slug: c.slug,
      name: c.name,
      modelName: c.modelName,
      dim: c.dim,
      types,
      indexedChunks: total,
    });
  }
  return rows;
}

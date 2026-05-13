/**
 * Service layer for collection rows.
 *
 * `createCollection` returns the cleartext bearer token **exactly once** —
 * the only callers are the REST POST handler and the CLI `bootstrap`
 * command. Both surface the token to the operator, then forget it.
 * Persistence keeps only the argon2id hash + 4-char preview.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, embeddingModel } from "@/lib/db/schema";
import { mintBearer, verifyBearer } from "@/lib/auth/bearer";
import { loadConfig } from "@/lib/config";
import type { CollectionRow } from "./types";

export type CreateCollectionInput = {
  slug: string;
  name: string;
  embeddingModelId: string;
};

export type CollectionListItem = Omit<CollectionRow, "mcpTokenHash">;

export type CollectionWithBearer = CollectionListItem & {
  mcpBearerToken: string;
  mcpEndpoint: string;
};

function mcpEndpointFor(slug: string): string {
  const base = loadConfig().PUBLIC_BASE_URL.replace(/\/+$/, "");
  return `${base}/mcp/${slug}`;
}

function publicShape(row: CollectionRow): CollectionListItem {
  const { mcpTokenHash: _drop, ...rest } = row;
  return rest;
}

export async function createCollection(
  input: CreateCollectionInput,
): Promise<CollectionWithBearer> {
  const [model] = await db
    .select({ id: embeddingModel.id })
    .from(embeddingModel)
    .where(eq(embeddingModel.id, input.embeddingModelId))
    .limit(1);
  if (!model) {
    throw new Error(`embedding_model ${input.embeddingModelId} not found`);
  }

  const bearer = await mintBearer();

  const [row] = await db
    .insert(collection)
    .values({
      slug: input.slug,
      name: input.name,
      embeddingModelId: input.embeddingModelId,
      mcpTokenHash: bearer.hash,
      mcpTokenPreview: bearer.preview,
    })
    .returning();

  if (!row) throw new Error("insert returned no row");

  return {
    ...publicShape(row),
    mcpBearerToken: bearer.cleartext,
    mcpEndpoint: mcpEndpointFor(row.slug),
  };
}

export async function listCollections(): Promise<CollectionListItem[]> {
  const rows = await db.select().from(collection);
  return rows.map(publicShape);
}

/**
 * Look up a collection by slug, verify the candidate bearer matches its
 * hash, and return `collection.id` on success or `null` on any failure.
 * Used by `src/middleware.ts` / `src/app/mcp/[slug]/route.ts` for
 * MCP-route auth. Pure function — directly unit-testable.
 */
export async function resolveCollectionByBearer(
  slug: string,
  candidate: string,
): Promise<{ id: string; embeddingModelId: string } | null> {
  const [row] = await db
    .select({
      id: collection.id,
      mcpTokenHash: collection.mcpTokenHash,
      embeddingModelId: collection.embeddingModelId,
    })
    .from(collection)
    .where(eq(collection.slug, slug))
    .limit(1);

  if (!row) return null;
  const ok = await verifyBearer(row.mcpTokenHash, candidate);
  return ok ? { id: row.id, embeddingModelId: row.embeddingModelId } : null;
}

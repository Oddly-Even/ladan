/**
 * DB-aware confidentiality checks for the operator UI's enforcement points.
 * Each resolves a model's credential locality + the relevant data sensitivity
 * and returns a `ClearanceVerdict` to render as an advisory warning (posture is
 * warn + override — nothing here blocks a save).
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, embeddingModel, providerCredential } from "@/lib/db/schema";
import { collectionMaxSensitivity } from "@/lib/confidentiality/sql";
import { evaluateModelOverData, type ClearanceVerdict } from "@/lib/confidentiality/gate";

export type ModelClearance = ClearanceVerdict & { modelName: string };

/**
 * Is a collection's pinned embedding model cleared for the most sensitive
 * content the collection holds? This is the highest-leverage gate: the
 * embedding model touches every document at ingest, and it can't fall back to
 * an alternative the way reranking can. Returns null when the collection has no
 * embedding model (nothing to check).
 */
export async function collectionEmbeddingClearance(
  collectionId: string,
): Promise<ModelClearance | null> {
  const [row] = await db
    .select({
      modelName: embeddingModel.name,
      dataLocality: providerCredential.dataLocality,
    })
    .from(collection)
    .innerJoin(embeddingModel, eq(embeddingModel.id, collection.embeddingModelId))
    .innerJoin(providerCredential, eq(providerCredential.id, embeddingModel.providerCredentialId))
    .where(eq(collection.id, collectionId));
  if (!row) return null;
  const sensitivity = await collectionMaxSensitivity(collectionId);
  return { ...evaluateModelOverData(row.dataLocality, sensitivity), modelName: row.modelName };
}

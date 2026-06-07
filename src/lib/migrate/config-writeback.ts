/**
 * Keep the active config document in sync with a completed model-migration
 * cutover. The cutover changes a collection's embedding model in the live tables
 * outside the normal promote path (it's the terminal commit of a long background
 * process — it can't route through draft→promote). Per the decided reconciliation
 * strategy, we WRITE BACK: reflect the new model into the active document as a new
 * active version, so the drift check stays green and the document stays the source
 * of truth.
 *
 * A no-op when there is no active document (a deployment that hasn't adopted the
 * config document) or when the collection isn't config-managed in it.
 *
 * Source: src/lib/migrate/orchestrate.ts (callers); src/lib/config-engine/drift.ts.
 */
import { eq } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { collection, embeddingModel, providerCredential } from "@/lib/db/schema";
import { getActive, supersedeWithSpec } from "@/lib/config-engine/versions/store";
import { invalidateActiveConfigRegistry } from "@/lib/config-engine/active-registry";
import type { LadanConfigSpec, ModelRef } from "@/lib/config-engine/spec";

async function modelRefForId(modelId: string): Promise<ModelRef | null> {
  const [row] = await db
    .select({
      modelName: embeddingModel.modelName,
      kind: providerCredential.kind,
      label: providerCredential.label,
    })
    .from(embeddingModel)
    .innerJoin(providerCredential, eq(embeddingModel.providerCredentialId, providerCredential.id))
    .where(eq(embeddingModel.id, modelId))
    .limit(1);
  if (!row) return null;
  return { provider: { kind: row.kind, label: row.label }, modelName: row.modelName };
}

function sameRef(a: ModelRef, b: ModelRef): boolean {
  return (
    a.provider.kind === b.provider.kind &&
    a.provider.label === b.provider.label &&
    a.modelName === b.modelName
  );
}

/**
 * Reflect `collectionId`'s new embedding model into the active config document.
 * Called after a cutover (with the new model) and after a rollback (with the
 * reverted model).
 */
export async function writeBackCollectionModel(
  collectionId: string,
  modelId: string,
): Promise<void> {
  const active = await getActive();
  if (!active) return; // no config document adopted yet — nothing to keep in sync

  const [coll] = await db
    .select({ slug: collection.slug })
    .from(collection)
    .where(eq(collection.id, collectionId))
    .limit(1);
  if (!coll) return;

  const ref = await modelRefForId(modelId);
  if (!ref) return;

  const spec = active.spec as LadanConfigSpec;
  const idx = spec.collections.findIndex((c) => c.slug === coll.slug);
  if (idx < 0) return; // collection not represented in the document — skip

  const current = spec.collections[idx]!.embeddingModel;
  if (current && current !== "default" && sameRef(current, ref)) return; // already in sync

  const next: LadanConfigSpec = {
    ...spec,
    collections: spec.collections.map((c, i) => (i === idx ? { ...c, embeddingModel: ref } : c)),
  };
  await supersedeWithSpec(next, `migration cutover: ${coll.slug} → ${ref.modelName}`, null);
  invalidateActiveConfigRegistry();
}

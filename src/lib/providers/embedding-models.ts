/**
 * Service layer for embedding_model rows.
 *
 * Embeddings are stored in two tiers (`chunk-embedding-tables.ts`): a global
 * content-addressed cache and per-(collection,type,model,dim) derived search
 * tables. Neither is provisioned at model-registration time — the cache is a
 * static table and derived tables are created lazily by the reconcile worker
 * when a tuple first has data. So creating a model is a plain row insert.
 */
import { count, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  collection,
  embeddingModel,
  mcpServerTool,
  providerCredential,
  uploadedFile,
} from "@/lib/db/schema";
import {
  getActiveConfigRegistry,
  type RegistryEmbeddingModel,
} from "@/lib/config-engine/active-registry";
import type { EmbeddingModelRow } from "./types";

/**
 * Overlay the active document's config fields onto an anchor row. The row keeps
 * identity + operational state (id, seq, providerCredentialId, createdAt); every
 * operator-set field comes from the registry, and `isDefault` reflects the
 * document's default selection rather than the projected flag.
 */
function overlayEmbeddingRow(
  row: EmbeddingModelRow,
  entry: RegistryEmbeddingModel,
  isDefault: boolean,
): EmbeddingModelRow {
  return {
    ...row,
    name: entry.name,
    modelName: entry.modelName,
    dim: entry.dim,
    chunkSize: entry.chunkSize ?? 512,
    chunkOverlap: entry.chunkOverlap ?? 64,
    passagePrefix: entry.passagePrefix ?? "",
    queryPrefix: entry.queryPrefix ?? "",
    pricingCurrency: entry.pricingCurrency ?? null,
    inputPricePerMillion: entry.inputPricePerMillion ?? null,
    isDefault,
  };
}

export type CreateEmbeddingModelInput = {
  name: string;
  providerCredentialId: string;
  modelName: string;
  dim: number;
  chunkSize?: number;
  chunkOverlap?: number;
  passagePrefix?: string;
  queryPrefix?: string;
  pricingCurrency?: string | null;
  inputPricePerMillion?: string | null;
};

export async function createEmbeddingModel(
  input: CreateEmbeddingModelInput,
): Promise<EmbeddingModelRow> {
  // FK check up-front for a clear error message before DDL runs.
  const [cred] = await db
    .select({ id: providerCredential.id })
    .from(providerCredential)
    .where(eq(providerCredential.id, input.providerCredentialId))
    .limit(1);
  if (!cred) {
    throw new Error(`provider_credential ${input.providerCredentialId} not found`);
  }

  // Auto-default-when-empty: if no embedding model is currently marked as
  // default, the new row claims that slot. Subsequent creates stay
  // non-default until the operator explicitly toggles. Wrapped in a
  // transaction so the "no default exists" check and the insert can't be
  // interleaved with a concurrent create that would also try to claim
  // default — the partial unique index is the ultimate guard, but the tx
  // gives a clean error path.
  return db.transaction(async (tx) => {
    const [counted] = await tx
      .select({ count: count() })
      .from(embeddingModel)
      .where(eq(embeddingModel.isDefault, true));
    const isDefault = (counted?.count ?? 0) === 0;
    const [row] = await tx
      .insert(embeddingModel)
      .values({ ...input, isDefault })
      .returning();
    if (!row) throw new Error("insert returned no row");
    return row;
  });
}

export async function listEmbeddingModels(): Promise<EmbeddingModelRow[]> {
  const registry = await getActiveConfigRegistry();
  const rows = await db.select().from(embeddingModel);
  if (!registry.activeVersion) return rows;
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const defaultId = registry.embeddingModels.default?.id ?? null;
  const out: EmbeddingModelRow[] = [];
  for (const entry of registry.embeddingModels.all) {
    const row = rowById.get(entry.id);
    if (row) out.push(overlayEmbeddingRow(row, entry, entry.id === defaultId));
  }
  return out;
}

export async function loadEmbeddingModel(id: string): Promise<EmbeddingModelRow | null> {
  const [row] = await db.select().from(embeddingModel).where(eq(embeddingModel.id, id)).limit(1);
  if (!row) return null;
  const registry = await getActiveConfigRegistry();
  const entry = registry.activeVersion ? registry.embeddingModels.byId.get(id) : undefined;
  return entry ? overlayEmbeddingRow(row, entry, registry.embeddingModels.default?.id === id) : row;
}

/**
 * The single embedding model flagged `is_default = true`, or null when no
 * default has been set yet. Used by the operator UI to pre-fill the
 * embedding-model select on the new-collection dialog and the
 * file-workbench template parameter form.
 */
export async function loadDefaultEmbeddingModel(): Promise<EmbeddingModelRow | null> {
  const registry = await getActiveConfigRegistry();
  if (registry.activeVersion && registry.embeddingModels.default) {
    const entry = registry.embeddingModels.default;
    const [row] = await db
      .select()
      .from(embeddingModel)
      .where(eq(embeddingModel.id, entry.id))
      .limit(1);
    if (row) return overlayEmbeddingRow(row, entry, true);
  }
  const [row] = await db
    .select()
    .from(embeddingModel)
    .where(eq(embeddingModel.isDefault, true))
    .limit(1);
  return row ?? null;
}

/**
 * Flip the default flag onto the row matched by `id`. Clears any
 * pre-existing default in the same transaction so the partial unique
 * index never sees a moment with two true values. Returns the updated row
 * or null when no row matches.
 */
export async function setEmbeddingModelDefault(id: string): Promise<EmbeddingModelRow | null> {
  return db.transaction(async (tx) => {
    await tx
      .update(embeddingModel)
      .set({ isDefault: false })
      .where(eq(embeddingModel.isDefault, true));
    const [row] = await tx
      .update(embeddingModel)
      .set({ isDefault: true })
      .where(eq(embeddingModel.id, id))
      .returning();
    return row ?? null;
  });
}

export type UpdateEmbeddingModelInput = {
  name?: string;
  chunkSize?: number;
  chunkOverlap?: number;
  passagePrefix?: string;
  queryPrefix?: string;
  /**
   * Pricing block: both fields must be patched together (all-set or all-NULL
   * — DB CHECK enforces this; the API-level Zod schema mirrors it). Use
   * `null` to explicitly clear a previously-set price.
   */
  pricingCurrency?: string | null;
  inputPricePerMillion?: string | null;
};

/**
 * Patch an embedding model. Only the "tunable" fields are accepted — see the
 * comment on `EmbeddingModelUpdateSchema` for why `modelName`, `dim`, and the
 * credential link are intentionally immutable. Returns the updated row or
 * null if the model doesn't exist.
 */
export async function updateEmbeddingModel(
  id: string,
  input: UpdateEmbeddingModelInput,
): Promise<EmbeddingModelRow | null> {
  const patch: Partial<typeof embeddingModel.$inferInsert> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.chunkSize !== undefined) patch.chunkSize = input.chunkSize;
  if (input.chunkOverlap !== undefined) patch.chunkOverlap = input.chunkOverlap;
  if (input.passagePrefix !== undefined) patch.passagePrefix = input.passagePrefix;
  if (input.queryPrefix !== undefined) patch.queryPrefix = input.queryPrefix;
  if (input.pricingCurrency !== undefined) patch.pricingCurrency = input.pricingCurrency;
  if (input.inputPricePerMillion !== undefined)
    patch.inputPricePerMillion = input.inputPricePerMillion;
  if (Object.keys(patch).length === 0) {
    return loadEmbeddingModel(id);
  }
  const [updated] = await db
    .update(embeddingModel)
    .set(patch)
    .where(eq(embeddingModel.id, id))
    .returning();
  return updated ?? null;
}

/**
 * Counts of rows that depend on this embedding model. An embedding model is
 * deletable when every count is zero. `toolCount` covers `mcp_server_tool`
 * rows whose JSONB config pins this model (currently only `file_workbench_qa`
 * stores `embeddingModelId`; the JSON accessor is generic so future tool
 * kinds that pin one are caught without changing this code).
 */
export type EmbeddingModelUsage = {
  collectionCount: number;
  uploadedFileCount: number;
  toolCount: number;
};

export async function getEmbeddingModelUsage(id: string): Promise<EmbeddingModelUsage> {
  const [collections, files, tools] = await Promise.all([
    db
      .select({ n: count() })
      .from(collection)
      .where(eq(collection.embeddingModelId, id))
      .then((r) => r[0]?.n ?? 0),
    db
      .select({ n: count() })
      .from(uploadedFile)
      .where(eq(uploadedFile.embeddingModelId, id))
      .then((r) => r[0]?.n ?? 0),
    db
      .select({ n: count() })
      .from(mcpServerTool)
      .where(sql`${mcpServerTool.config}->>'embeddingModelId' = ${id}`)
      .then((r) => r[0]?.n ?? 0),
  ]);
  return { collectionCount: collections, uploadedFileCount: files, toolCount: tools };
}

/**
 * Bulk variant for the providers page: returns a usage map for every model
 * id in one query per dependency table. Avoids N+1 when rendering the list.
 */
export async function listEmbeddingModelUsage(): Promise<Map<string, EmbeddingModelUsage>> {
  const [byCollection, byFile, byTool] = await Promise.all([
    db
      .select({ id: collection.embeddingModelId, n: count() })
      .from(collection)
      .groupBy(collection.embeddingModelId),
    db
      .select({ id: uploadedFile.embeddingModelId, n: count() })
      .from(uploadedFile)
      .groupBy(uploadedFile.embeddingModelId),
    db
      .select({
        id: sql<string>`${mcpServerTool.config}->>'embeddingModelId'`.as("id"),
        n: count(),
      })
      .from(mcpServerTool)
      .where(sql`${mcpServerTool.config} ? 'embeddingModelId'`)
      .groupBy(sql`${mcpServerTool.config}->>'embeddingModelId'`),
  ]);

  const usage = new Map<string, EmbeddingModelUsage>();
  function bump(id: string, field: keyof EmbeddingModelUsage, n: number) {
    const existing = usage.get(id) ?? {
      collectionCount: 0,
      uploadedFileCount: 0,
      toolCount: 0,
    };
    existing[field] = n;
    usage.set(id, existing);
  }
  for (const r of byCollection) bump(r.id, "collectionCount", r.n);
  for (const r of byFile) bump(r.id, "uploadedFileCount", r.n);
  for (const r of byTool) {
    if (r.id) bump(r.id, "toolCount", r.n);
  }
  return usage;
}

export type DeleteEmbeddingModelResult =
  | { deleted: true }
  | { deleted: false; reason: "not_found" }
  | { deleted: false; reason: "in_use"; usage: EmbeddingModelUsage };

/**
 * Delete an embedding model row when nothing depends on it. The `chunk_embedding_{dim}`
 * table is shared across all models of the same dim, so it is intentionally
 * left in place — orphan rows are scoped by `embedding_model_id` and a future
 * GC sweep can drop them; in practice no orphans exist because deletion is
 * blocked while collections or uploaded files reference the model.
 */
export async function deleteEmbeddingModel(id: string): Promise<DeleteEmbeddingModelResult> {
  const usage = await getEmbeddingModelUsage(id);
  if (usage.collectionCount > 0 || usage.uploadedFileCount > 0 || usage.toolCount > 0) {
    return { deleted: false, reason: "in_use", usage };
  }
  const [row] = await db
    .delete(embeddingModel)
    .where(eq(embeddingModel.id, id))
    .returning({ id: embeddingModel.id });
  if (!row) return { deleted: false, reason: "not_found" };
  return { deleted: true };
}

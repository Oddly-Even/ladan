/**
 * Service layer for embedding_model rows.
 *
 * Embeddings are stored in two tiers (`chunk-embedding-tables.ts`): a global
 * content-addressed cache and per-(collection,type,model,dim) derived search
 * tables. Neither is provisioned at model-registration time — the cache is a
 * static table and derived tables are created lazily by the reconcile worker
 * when a tuple first has data. So creating a model is a plain row insert.
 */
import { and, count, eq, ne, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import {
  collection,
  embeddingModel,
  mcpServer,
  providerCredential,
  uploadedFile,
} from "@/lib/db/schema";
import { listProviderCredentials } from "./credentials";
import {
  PROBE_MIN_SIMILARITY,
  probeSameModel,
  type ProbeEmbedFn,
  type SameModelProbeResult,
} from "./embedding-probe";
import type { EmbeddingModelRow } from "./types";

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
  return db.select().from(embeddingModel);
}

export type EmbeddingModelOption = { id: string; name: string; providerLabel: string };

/**
 * Embedding models shaped for the operator UI's collection-create form: each
 * model carries its provider-credential label (for grouping) and the id of the
 * deployment default is returned alongside so the picker can pre-select it.
 * Joins `listEmbeddingModels()` with `listProviderCredentials()` — the same
 * shape every surface that offers inline collection creation needs, so it lives
 * here instead of being re-derived per page.
 */
export async function listEmbeddingModelOptions(): Promise<{
  models: EmbeddingModelOption[];
  defaultId?: string;
}> {
  const [models, credentials] = await Promise.all([
    listEmbeddingModels(),
    listProviderCredentials(),
  ]);
  const credentialLabels = new Map(credentials.map((c) => [c.id, c.label]));
  return {
    models: models.map((m) => ({
      id: m.id,
      name: m.name,
      providerLabel: credentialLabels.get(m.providerCredentialId) ?? "Unknown",
    })),
    defaultId: models.find((m) => m.isDefault)?.id,
  };
}

export async function loadEmbeddingModel(id: string): Promise<EmbeddingModelRow | null> {
  const [row] = await db.select().from(embeddingModel).where(eq(embeddingModel.id, id)).limit(1);
  return row ?? null;
}

/**
 * The single embedding model flagged `is_default = true`, or null when no
 * default has been set yet. Used by the operator UI to pre-fill the
 * embedding-model select on the new-collection dialog and the
 * file-workbench template parameter form.
 */
export async function loadDefaultEmbeddingModel(): Promise<EmbeddingModelRow | null> {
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
      .from(mcpServer)
      .where(
        sql`EXISTS (
        SELECT 1 FROM jsonb_each_text(${mcpServer.parameterValues}) kv WHERE kv.value = ${id}
      )`,
      )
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
        id: sql<string>`kv.value`.as("id"),
        n: count(),
      })
      .from(mcpServer)
      .innerJoin(
        sql`LATERAL jsonb_each_text(${mcpServer.parameterValues}) kv`,
        sql`kv.value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`,
      )
      .groupBy(sql`kv.value`),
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

// ---------------------------------------------------------------------------
// Same-model standby provider
// ---------------------------------------------------------------------------

export type StandbyProbeOutcome = {
  model: EmbeddingModelRow;
  /** Null when the standby was cleared (no probe runs for a clear). */
  probe: SameModelProbeResult | null;
};

function describeProbeFailure(probe: SameModelProbeResult): string {
  if (probe.minSimilarity === null) {
    return (
      `standby provider does not serve the same model: embedding dimensions differ ` +
      `(${probe.dimActive} vs ${probe.dimStandby})`
    );
  }
  return (
    `standby provider does not serve the same model: cosine similarity ` +
    `${probe.minSimilarity.toFixed(4)} is below the ${PROBE_MIN_SIMILARITY} bar. ` +
    `Same weights behind two hosts score ~1.0; this looks like different weights.`
  );
}

/**
 * Set (or clear, with null) the standby provider credential. Setting runs
 * the same-weights probe through BOTH credentials and rejects on mismatch —
 * a lookalike model would silently corrupt retrieval, so this fails loudly
 * at configuration time. `standbyModelName` is the wire id the standby
 * serves when it differs from the row's `modelName` (normalized to NULL
 * when identical); the probe embeds each side with its own id.
 */
export async function setEmbeddingModelStandby(
  id: string,
  standbyProviderCredentialId: string | null,
  standbyModelName: string | null = null,
  embedTexts?: ProbeEmbedFn,
): Promise<StandbyProbeOutcome> {
  const model = await loadEmbeddingModel(id);
  if (!model) throw new Error(`embedding_model ${id} not found`);

  if (standbyProviderCredentialId === null) {
    const [updated] = await db
      .update(embeddingModel)
      .set({ standbyProviderCredentialId: null, standbyModelName: null })
      .where(eq(embeddingModel.id, id))
      .returning();
    return { model: updated!, probe: null };
  }

  if (standbyProviderCredentialId === model.providerCredentialId) {
    throw new Error("standby credential must differ from the active credential");
  }
  const [cred] = await db
    .select({ id: providerCredential.id })
    .from(providerCredential)
    .where(eq(providerCredential.id, standbyProviderCredentialId))
    .limit(1);
  if (!cred) throw new Error(`provider_credential ${standbyProviderCredentialId} not found`);

  const standbyWire = standbyModelName === model.modelName ? null : standbyModelName;
  const probe = await probeSameModel(
    model.providerCredentialId,
    standbyProviderCredentialId,
    model.modelName,
    standbyWire ?? model.modelName,
    embedTexts,
  );
  if (!probe.pass) throw new Error(describeProbeFailure(probe));

  const [updated] = await db
    .update(embeddingModel)
    .set({ standbyProviderCredentialId, standbyModelName: standbyWire })
    .where(eq(embeddingModel.id, id))
    .returning();
  return { model: updated!, probe };
}

/**
 * Atomically EXCHANGE the active and standby credentials. Re-probes first
 * (the swap moment is when correctness matters most). Swapping back is the
 * same call again. Clears `failover_at` — a deliberate operator action
 * supersedes any automatic flip.
 */
export async function swapEmbeddingModelProvider(
  id: string,
  embedTexts?: ProbeEmbedFn,
): Promise<StandbyProbeOutcome> {
  const model = await loadEmbeddingModel(id);
  if (!model) throw new Error(`embedding_model ${id} not found`);
  const standby = model.standbyProviderCredentialId;
  if (!standby) throw new Error("no standby provider is configured for this model");
  const standbyWire = model.standbyModelName ?? model.modelName;

  // The (credential, model_name) unique index would reject the swap if the
  // operator also registered the standby's wire model as a SEPARATE row
  // under the standby credential. Surface that clearly instead of a
  // constraint error.
  const [collision] = await db
    .select({ id: embeddingModel.id, name: embeddingModel.name })
    .from(embeddingModel)
    .where(
      and(
        eq(embeddingModel.providerCredentialId, standby),
        eq(embeddingModel.modelName, standbyWire),
        ne(embeddingModel.id, id),
      ),
    )
    .limit(1);
  if (collision) {
    throw new Error(
      `cannot swap: "${collision.name}" already registers ${standbyWire} under the standby ` +
        `credential. Delete that duplicate row — the standby mechanism replaces it.`,
    );
  }

  const probe = await probeSameModel(
    model.providerCredentialId,
    standby,
    model.modelName,
    standbyWire,
    embedTexts,
  );
  if (!probe.pass) throw new Error(describeProbeFailure(probe));

  // The wire ids travel with their credentials: after the swap the standby's
  // id becomes the row's model_name and the old active id is retained as
  // standby_model_name (NULL when the ids are identical).
  const [updated] = await db
    .update(embeddingModel)
    .set({
      providerCredentialId: standby,
      standbyProviderCredentialId: model.providerCredentialId,
      modelName: standbyWire,
      standbyModelName: model.standbyModelName !== null ? model.modelName : null,
      failoverAt: null,
    })
    .where(eq(embeddingModel.id, id))
    .returning();
  return { model: updated!, probe };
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

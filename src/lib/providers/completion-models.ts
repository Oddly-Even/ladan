/**
 * Service layer for `completion_model` rows. Mirrors the embedding-model
 * service shape so the operator's mental model is the same on both sides:
 *
 *   1. Pick a provider credential.
 *   2. Register a model (`createCompletionModel`) — pins the wire-level
 *      model id under a human-readable name.
 *   3. Templates / tools reference the row by id; the chat-model factory
 *      loads the row at use time to materialize a `LanguageModelV3`.
 *
 * Sampling params (temperature, top_p, max_tokens, system) live on the
 * caller, not the row — same model can drive many prompt strategies.
 */
import { count, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { completionModel, mcpServer, providerCredential } from "@/lib/db/schema";
import { listProviderCredentials } from "./credentials";
import type { CompletionModelRow } from "./types";

export type CreateCompletionModelInput = {
  name: string;
  providerCredentialId: string;
  modelName: string;
  pricingCurrency?: string | null;
  inputPricePerMillion?: string | null;
  outputPricePerMillion?: string | null;
  cachedInputPricePerMillion?: string | null;
};

export async function createCompletionModel(
  input: CreateCompletionModelInput,
): Promise<CompletionModelRow> {
  // FK check up-front for a clear error before the insert hits the constraint.
  const [cred] = await db
    .select({ id: providerCredential.id })
    .from(providerCredential)
    .where(eq(providerCredential.id, input.providerCredentialId))
    .limit(1);
  if (!cred) {
    throw new Error(`provider_credential ${input.providerCredentialId} not found`);
  }

  // Auto-default-when-empty — mirror of `createEmbeddingModel`. Helper
  // default is separate from the template-prefill default; a fresh
  // deployment's first chat model sensibly fills both roles.
  return db.transaction(async (tx) => {
    const [defaultCounted] = await tx
      .select({ count: count() })
      .from(completionModel)
      .where(eq(completionModel.isDefault, true));
    const [helperCounted] = await tx
      .select({ count: count() })
      .from(completionModel)
      .where(eq(completionModel.isHelperDefault, true));
    const isDefault = (defaultCounted?.count ?? 0) === 0;
    const isHelperDefault = (helperCounted?.count ?? 0) === 0;
    const [row] = await tx
      .insert(completionModel)
      .values({ ...input, isDefault, isHelperDefault })
      .returning();
    if (!row) throw new Error("insert returned no row");
    return row;
  });
}

export async function listCompletionModels(): Promise<CompletionModelRow[]> {
  return db.select().from(completionModel);
}

export type CompletionModelOption = { id: string; name: string; providerLabel: string };

/**
 * Completion models shaped for the operator UI's model pickers (the goal
 * funnel's file-upload chat-model select): each carries its provider-credential
 * label for grouping, and the deployment default id is returned alongside so the
 * picker can pre-select it. Mirror of {@link listEmbeddingModelOptions}.
 */
export async function listCompletionModelOptions(): Promise<{
  models: CompletionModelOption[];
  defaultId?: string;
}> {
  const [models, credentials] = await Promise.all([
    listCompletionModels(),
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

export async function loadCompletionModel(id: string): Promise<CompletionModelRow | null> {
  const [row] = await db.select().from(completionModel).where(eq(completionModel.id, id)).limit(1);
  return row ?? null;
}

/**
 * The single completion model flagged `is_default = true`, or null when
 * no default has been set yet.
 */
export async function loadDefaultCompletionModel(): Promise<CompletionModelRow | null> {
  const [row] = await db
    .select()
    .from(completionModel)
    .where(eq(completionModel.isDefault, true))
    .limit(1);
  return row ?? null;
}

/**
 * The single completion model used by platform helper prompts, or null when
 * no helper model has been configured.
 */
export async function loadDefaultHelperCompletionModel(): Promise<CompletionModelRow | null> {
  const [row] = await db
    .select()
    .from(completionModel)
    .where(eq(completionModel.isHelperDefault, true))
    .limit(1);
  return row ?? null;
}

/**
 * Flip the default flag onto the row matched by `id`. Transactional
 * clear-then-set so the partial unique index never sees two defaults.
 */
export async function setCompletionModelDefault(id: string): Promise<CompletionModelRow | null> {
  return db.transaction(async (tx) => {
    await tx
      .update(completionModel)
      .set({ isDefault: false })
      .where(eq(completionModel.isDefault, true));
    const [row] = await tx
      .update(completionModel)
      .set({ isDefault: true })
      .where(eq(completionModel.id, id))
      .returning();
    return row ?? null;
  });
}

/**
 * Flip the helper-default flag onto the row matched by `id`. Kept separate
 * from `setCompletionModelDefault` so helper prompts can use a small/cheap
 * model while file-workbench QA uses a different chat model if desired.
 */
export async function setCompletionModelHelperDefault(
  id: string,
): Promise<CompletionModelRow | null> {
  return db.transaction(async (tx) => {
    await tx
      .update(completionModel)
      .set({ isHelperDefault: false })
      .where(eq(completionModel.isHelperDefault, true));
    const [row] = await tx
      .update(completionModel)
      .set({ isHelperDefault: true })
      .where(eq(completionModel.id, id))
      .returning();
    return row ?? null;
  });
}

export type UpdateCompletionModelInput = {
  name?: string;
  pricingCurrency?: string | null;
  inputPricePerMillion?: string | null;
  outputPricePerMillion?: string | null;
  cachedInputPricePerMillion?: string | null;
};

/**
 * Patch a completion model. Name + pricing are editable — the
 * (credential, modelName) pair is the model's identity. Operators who
 * need a different model register a new row.
 *
 * Pricing all-or-nothing rule (DB CHECK enforces; pass `null` explicitly
 * to clear).
 */
export async function updateCompletionModel(
  id: string,
  input: UpdateCompletionModelInput,
): Promise<CompletionModelRow | null> {
  const patch: Partial<typeof completionModel.$inferInsert> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.pricingCurrency !== undefined) patch.pricingCurrency = input.pricingCurrency;
  if (input.inputPricePerMillion !== undefined)
    patch.inputPricePerMillion = input.inputPricePerMillion;
  if (input.outputPricePerMillion !== undefined)
    patch.outputPricePerMillion = input.outputPricePerMillion;
  if (input.cachedInputPricePerMillion !== undefined)
    patch.cachedInputPricePerMillion = input.cachedInputPricePerMillion;
  if (Object.keys(patch).length === 0) return loadCompletionModel(id);

  const [updated] = await db
    .update(completionModel)
    .set(patch)
    .where(eq(completionModel.id, id))
    .returning();
  return updated ?? null;
}

/**
 * Counts of `mcp_server_tool` rows whose JSONB config pins this completion
 * model (file_workbench's `qa` + `summarize` are the producers today; the
 * accessor is generic so future tool kinds are caught automatically). A
 * completion model is deletable when `toolCount` is zero.
 */
export type CompletionModelUsage = {
  toolCount: number;
};

export async function getCompletionModelUsage(id: string): Promise<CompletionModelUsage> {
  // Template-backed endpoints bind models in parameterValues (e.g.
  // completion_model_id / judge / synthesis pickers) — count the servers
  // whose parameters reference this model.
  const [row] = await db.select({ n: count() }).from(mcpServer).where(sql`EXISTS (
      SELECT 1 FROM jsonb_each_text(${mcpServer.parameterValues}) kv WHERE kv.value = ${id}
    )`);
  return { toolCount: row?.n ?? 0 };
}

export async function listCompletionModelUsage(): Promise<Map<string, CompletionModelUsage>> {
  // One row per (server, referenced model id) over the template parameter
  // values, restricted to values that look like uuids so plain-string
  // parameters can't collide with a model id.
  const rows = await db
    .select({
      id: sql<string>`kv.value`.as("id"),
      n: count(),
    })
    .from(mcpServer)
    .innerJoin(
      sql`LATERAL jsonb_each_text(${mcpServer.parameterValues}) kv`,
      sql`kv.value ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'`,
    )
    .groupBy(sql`kv.value`);

  const usage = new Map<string, CompletionModelUsage>();
  for (const r of rows) {
    if (r.id) usage.set(r.id, { toolCount: r.n });
  }
  return usage;
}

export type DeleteCompletionModelResult =
  | { deleted: true }
  | { deleted: false; reason: "not_found" }
  | { deleted: false; reason: "in_use"; usage: CompletionModelUsage };

export async function deleteCompletionModel(id: string): Promise<DeleteCompletionModelResult> {
  const usage = await getCompletionModelUsage(id);
  if (usage.toolCount > 0) {
    return { deleted: false, reason: "in_use", usage };
  }
  const [row] = await db
    .delete(completionModel)
    .where(eq(completionModel.id, id))
    .returning({ id: completionModel.id });
  if (!row) return { deleted: false, reason: "not_found" };
  return { deleted: true };
}

/**
 * Service layer for `rerank_model` rows — mirrors the completion-model
 * service shape (pick credential → register model → tools reference by id →
 * factory loads the row at use time). Reranking has a single default (no
 * "helper" split) and a per-1,000-searches price.
 */
import { count, eq, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { mcpServerTool, providerCredential, rerankModel } from "@/lib/db/schema";
import { resolveRerankModelFromRegistry } from "@/lib/config-engine/registry-lookups";
import {
  getActiveConfigRegistry,
  type RegistryRerankModel,
} from "@/lib/config-engine/active-registry";
import type { ModelPricing, ProviderKind } from "@/lib/usage/types";
import type { RerankModelRow } from "./types";

function overlayRerankRow(
  row: RerankModelRow,
  entry: RegistryRerankModel,
  isDefault: boolean,
): RerankModelRow {
  return {
    ...row,
    name: entry.name,
    modelName: entry.modelName,
    maxInputTokens: entry.maxInputTokens ?? null,
    pricingCurrency: entry.pricingCurrency ?? null,
    inputPricePerMillion: entry.inputPricePerMillion ?? null,
    isDefault,
  };
}

export type CreateRerankModelInput = {
  name: string;
  providerCredentialId: string;
  modelName: string;
  maxInputTokens?: number | null;
  pricingCurrency?: string | null;
  inputPricePerMillion?: string | null;
};

export async function createRerankModel(input: CreateRerankModelInput): Promise<RerankModelRow> {
  const [cred] = await db
    .select({ id: providerCredential.id })
    .from(providerCredential)
    .where(eq(providerCredential.id, input.providerCredentialId))
    .limit(1);
  if (!cred) {
    throw new Error(`provider_credential ${input.providerCredentialId} not found`);
  }

  // Auto-default-when-empty — mirror of createEmbeddingModel/createCompletionModel.
  return db.transaction(async (tx) => {
    const [defaultCounted] = await tx
      .select({ count: count() })
      .from(rerankModel)
      .where(eq(rerankModel.isDefault, true));
    const isDefault = (defaultCounted?.count ?? 0) === 0;
    const [row] = await tx
      .insert(rerankModel)
      .values({ ...input, isDefault })
      .returning();
    if (!row) throw new Error("insert returned no row");
    return row;
  });
}

export async function listRerankModels(): Promise<RerankModelRow[]> {
  const registry = await getActiveConfigRegistry();
  const rows = await db.select().from(rerankModel);
  if (!registry.activeVersion) return rows;
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const defaultId = registry.rerankModels.default?.id ?? null;
  const out: RerankModelRow[] = [];
  for (const entry of registry.rerankModels.all) {
    const row = rowById.get(entry.id);
    if (row) out.push(overlayRerankRow(row, entry, entry.id === defaultId));
  }
  return out;
}

export async function loadRerankModel(id: string): Promise<RerankModelRow | null> {
  const [row] = await db.select().from(rerankModel).where(eq(rerankModel.id, id)).limit(1);
  if (!row) return null;
  const registry = await getActiveConfigRegistry();
  const entry = registry.activeVersion ? registry.rerankModels.byId.get(id) : undefined;
  return entry ? overlayRerankRow(row, entry, registry.rerankModels.default?.id === id) : row;
}

/** The deployment default rerank model, or null when none is registered. */
export async function loadDefaultRerankModel(): Promise<RerankModelRow | null> {
  const registry = await getActiveConfigRegistry();
  if (registry.activeVersion && registry.rerankModels.default) {
    const entry = registry.rerankModels.default;
    const [row] = await db.select().from(rerankModel).where(eq(rerankModel.id, entry.id)).limit(1);
    if (row) return overlayRerankRow(row, entry, true);
  }
  const [row] = await db.select().from(rerankModel).where(eq(rerankModel.isDefault, true)).limit(1);
  return row ?? null;
}

/** Flip the default flag onto `id`. Transactional clear-then-set. */
export async function setRerankModelDefault(id: string): Promise<RerankModelRow | null> {
  return db.transaction(async (tx) => {
    await tx.update(rerankModel).set({ isDefault: false }).where(eq(rerankModel.isDefault, true));
    const [row] = await tx
      .update(rerankModel)
      .set({ isDefault: true })
      .where(eq(rerankModel.id, id))
      .returning();
    return row ?? null;
  });
}

export type UpdateRerankModelInput = {
  name?: string;
  maxInputTokens?: number | null;
  pricingCurrency?: string | null;
  inputPricePerMillion?: string | null;
};

export async function updateRerankModel(
  id: string,
  input: UpdateRerankModelInput,
): Promise<RerankModelRow | null> {
  const patch: Partial<typeof rerankModel.$inferInsert> = {};
  if (input.name !== undefined) patch.name = input.name;
  if (input.maxInputTokens !== undefined) patch.maxInputTokens = input.maxInputTokens;
  if (input.pricingCurrency !== undefined) patch.pricingCurrency = input.pricingCurrency;
  if (input.inputPricePerMillion !== undefined)
    patch.inputPricePerMillion = input.inputPricePerMillion;
  if (Object.keys(patch).length === 0) return loadRerankModel(id);

  const [updated] = await db
    .update(rerankModel)
    .set(patch)
    .where(eq(rerankModel.id, id))
    .returning();
  return updated ?? null;
}

/**
 * Count of `mcp_server_tool` rows whose JSONB config pins this rerank model
 * (search_knowledge + deep_retrieve carry an optional `rerankModelId`). A
 * rerank model is deletable when `toolCount` is zero.
 */
export type RerankModelUsage = { toolCount: number };

export async function getRerankModelUsage(id: string): Promise<RerankModelUsage> {
  const [row] = await db
    .select({ n: count() })
    .from(mcpServerTool)
    .where(sql`${mcpServerTool.config}->>'rerankModelId' = ${id}`);
  return { toolCount: row?.n ?? 0 };
}

export async function listRerankModelUsage(): Promise<Map<string, RerankModelUsage>> {
  const rows = await db
    .select({
      id: sql<string>`${mcpServerTool.config}->>'rerankModelId'`.as("id"),
      n: count(),
    })
    .from(mcpServerTool)
    .where(sql`${mcpServerTool.config} ? 'rerankModelId'`)
    .groupBy(sql`${mcpServerTool.config}->>'rerankModelId'`);

  const usage = new Map<string, RerankModelUsage>();
  for (const r of rows) {
    if (r.id) usage.set(r.id, { toolCount: r.n });
  }
  return usage;
}

export type DeleteRerankModelResult =
  | { deleted: true }
  | { deleted: false; reason: "not_found" }
  | { deleted: false; reason: "in_use"; usage: RerankModelUsage };

export async function deleteRerankModel(id: string): Promise<DeleteRerankModelResult> {
  const usage = await getRerankModelUsage(id);
  if (usage.toolCount > 0) {
    return { deleted: false, reason: "in_use", usage };
  }
  const [row] = await db
    .delete(rerankModel)
    .where(eq(rerankModel.id, id))
    .returning({ id: rerankModel.id });
  if (!row) return { deleted: false, reason: "not_found" };
  return { deleted: true };
}

/**
 * Resolved rerank-model pair: what the rerank client + usage recorder need.
 * Mirrors `resolveCompletionModel`.
 */
export type ResolvedRerankModel = {
  rerankModelId: string;
  providerCredentialId: string;
  modelName: string;
  providerKind: ProviderKind;
  /** Context window in tokens, or null to use the rerank service's default. */
  maxInputTokens: number | null;
  pricing: ModelPricing;
};

export async function resolveRerankModel(rerankModelId: string): Promise<ResolvedRerankModel> {
  return resolveRerankModelFromRegistry(rerankModelId);
}

/**
 * Resolve an embedding model row + a live embedder client by model id —
 * the by-id sibling of `embedderForCredentialId` for callers that also
 * need the model row (prefixes, dim, pricing) alongside the client.
 * Returns null when the model or its credential no longer exists
 * (collection mid-teardown) so callers can skip instead of throwing
 * mid-batch.
 */
import { eq } from "drizzle-orm";
import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import { db } from "@/lib/db/client";
import { embeddingModel, providerCredential } from "@/lib/db/schema";
import { loadProviderCredential } from "@/lib/providers/credentials";
import { embeddingModelForCredential } from "@/lib/providers/ai-sdk-factory";
import { resilientEmbedder } from "@/lib/providers/resilient-embedder";
import type { ProviderKind } from "@/lib/usage/types";

export type ResolvedEmbeddingModel = {
  model: typeof embeddingModel.$inferSelect;
  providerKind: ProviderKind;
  embedder: EmbeddingModelV3;
};

export async function resolveEmbeddingModel(
  embeddingModelId: string,
  embeddingModelFactory?: (
    credentialId: string,
    modelName: string,
  ) => Promise<EmbeddingModelV3> | EmbeddingModelV3,
): Promise<ResolvedEmbeddingModel | null> {
  const [resolved] = await db
    .select({ model: embeddingModel, providerKind: providerCredential.kind })
    .from(embeddingModel)
    .innerJoin(providerCredential, eq(providerCredential.id, embeddingModel.providerCredentialId))
    .where(eq(embeddingModel.id, embeddingModelId))
    .limit(1);
  if (!resolved) return null;

  if (embeddingModelFactory) {
    return {
      model: resolved.model,
      providerKind: resolved.providerKind,
      embedder: await embeddingModelFactory(
        resolved.model.providerCredentialId,
        resolved.model.modelName,
      ),
    };
  }
  const cred = await loadProviderCredential(resolved.model.providerCredentialId);
  if (!cred) return null;
  return {
    model: resolved.model,
    providerKind: resolved.providerKind,
    // Wrapped for fault accounting + the one-shot standby rescue.
    embedder: resilientEmbedder(
      embeddingModelForCredential(cred, resolved.model.modelName),
      resolved.model,
    ),
  };
}

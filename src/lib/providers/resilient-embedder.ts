/**
 * Per-call standby rescue for embedding providers (fallback "Phase 2a").
 *
 * Wraps an `EmbeddingModelV3` so that a call failing with a classified
 * provider fault (429/5xx/timeout/network — see `provider-faults.ts`) is
 * retried ONCE against the model's standby credential, when one is
 * configured. A search query that would have errored mid-conversation
 * instead succeeds one failure later. No state, no circuit breaker, no
 * config mutation: the active credential stays active, and the dashboard
 * fault banner tells the operator the primary is failing so THEY decide
 * whether to swap (see docs/provider-fallback.md).
 *
 * Every wrapped call also feeds the detection flags: faults bump the
 * model's consecutive-fault streak, a primary success clears it — so
 * detection works even on models with no standby configured.
 */
import type { EmbeddingModelV3 } from "@ai-sdk/provider";
import { logger } from "@/lib/logger";
import { embedderForCredentialId } from "./ai-sdk-factory";
import { clearProviderFault, isProviderFault, noteProviderFault } from "./provider-faults";

const log = logger.child({ component: "resilient-embedder" });

/** The model-row fields the wrapper needs. Matches `embedding_model`. */
export type EmbedderModelRef = {
  id: string;
  modelName: string;
  providerCredentialId: string;
  standbyProviderCredentialId: string | null;
  /** Wire id the standby serves when it differs from `modelName`. */
  standbyModelName: string | null;
};

/**
 * Build the production embedder for a model row: the primary credential's
 * client, wrapped with fault accounting + the one-shot standby rescue.
 * The canonical default behind every call site's injectable factory seam.
 */
export async function embedderForModelRow(row: EmbedderModelRef): Promise<EmbeddingModelV3> {
  const primary = await embedderForCredentialId(row.providerCredentialId, row.modelName);
  return resilientEmbedder(primary, row);
}

export function resilientEmbedder(
  primary: EmbeddingModelV3,
  row: EmbedderModelRef,
  /** Test seam for the standby client. Defaults to the real factory. */
  buildStandby: (
    credentialId: string,
    modelName: string,
  ) => Promise<EmbeddingModelV3> | EmbeddingModelV3 = embedderForCredentialId,
): EmbeddingModelV3 {
  return {
    specificationVersion: "v3",
    provider: primary.provider,
    modelId: primary.modelId,
    maxEmbeddingsPerCall: primary.maxEmbeddingsPerCall,
    supportsParallelCalls: primary.supportsParallelCalls,
    async doEmbed(options) {
      try {
        const result = await primary.doEmbed(options);
        void clearProviderFault(row.id);
        return result;
      } catch (err) {
        if (!isProviderFault(err)) throw err;
        const standby = row.standbyProviderCredentialId;
        void noteProviderFault({
          embeddingModelId: row.id,
          modelName: row.modelName,
          rescued: standby !== null,
        });
        if (!standby) throw err;
        log.warn(
          {
            embeddingModelId: row.id,
            modelName: row.modelName,
            err: err instanceof Error ? err.message : String(err),
          },
          "embedding provider fault — rescuing the call on the standby credential",
        );
        const standbyModel = await buildStandby(standby, row.standbyModelName ?? row.modelName);
        return standbyModel.doEmbed(options);
      }
    },
  };
}

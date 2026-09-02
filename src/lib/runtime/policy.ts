/**
 * Runtime configuration for a derived tool surface.
 *
 * A runtime surface answers three questions independently: WHAT it may reach
 * (the grant's ceiling), WHICH activities it may perform (the grant's
 * capabilities), and WHICH models and retrieval settings the gated tools run
 * on. Only the third lives here — access never travels through this module.
 *
 * `RuntimeToolModels` is the seam a per-service policy plugs into: a runtime
 * channel resolves it from its service (`resolveServiceRuntimePolicy`), which
 * merges the service's overrides over the deployment defaults below. A service
 * with no policy row resolves to exactly these defaults, so the normal case is
 * unchanged.
 *
 * Any model can be absent — a deployment with no default completion model is a
 * legitimate state (retrieval-only). The surface degrades by omitting the tools
 * that need the missing model, the same way audio tools disappear without a
 * transcription model.
 *
 * Source: src/lib/runtime/surface.ts (the consumer),
 * src/lib/services/runtime-policy.ts (the per-service merge),
 * docs/runtime-endpoint.md.
 */
import type { AuthorityTier } from "@/lib/authority/tiers";
import {
  loadDefaultCompletionModel,
  loadDefaultHelperCompletionModel,
} from "@/lib/providers/completion-models";
import { loadDefaultRerankModel } from "@/lib/providers/rerank-models";
import { loadDefaultTranscriptionModel } from "@/lib/providers/transcription-models";

/** The models + retrieval policy a runtime tool surface builds its tools on. */
export type RuntimeToolModels = {
  /** Synthesis model (deep_retrieve / overview / deep_research / file qa + summarize). */
  completionModelId: string | null;
  /** Speech-to-text model; its presence is what surfaces the audio tools at all. */
  transcriptionModelId: string | null;
  /**
   * Groundedness scorer model (overview / deep_research / file qa). Null ⇒ the
   * synthesis tools run without groundedness scoring.
   */
  groundednessModelId: string | null;
  /**
   * Reranker for `search_knowledge` (precise mode), `deep_retrieve` and
   * `overview`. Null ⇒ results ship in fused / graded order.
   * (`deep_research` has never had a rerank stage.)
   */
  rerankModelId: string | null;
  /**
   * Operator-fixed provenance floor for `search_knowledge`. A caller may RAISE
   * it per query via `filters.authority_floor`, never lower it. Null ⇒ no
   * operator floor, so the caller's own filter is the only one.
   */
  authorityFloor: AuthorityTier | null;
  /** Collapse a tier-spanning result set to its highest tier present. */
  noMix: boolean;
  /** Percentage of synthesized answers that get groundedness-scored. */
  groundednessSamplePercent: number;
  /**
   * Attach interactive MCP Apps result UI where a tool has one — the
   * search-results cards on `search_knowledge` and the tabular-results grid on
   * the query tools. One axis, all widgets: non-Apps hosts see unchanged tools.
   */
  resultUi: boolean;
};

/** What the retrieval-policy axes mean when nothing overrides them. */
export const RUNTIME_POLICY_DEFAULTS = {
  authorityFloor: null,
  noMix: false,
  groundednessSamplePercent: 100,
  resultUi: false,
} as const satisfies Pick<
  RuntimeToolModels,
  "authorityFloor" | "noMix" | "groundednessSamplePercent" | "resultUi"
>;

/**
 * Build a `RuntimeToolModels` from only the axes a caller actually means.
 * Everything unstated is "no model / default setting", which is the safe
 * reading: a surface omits the tools it has no model for. Used by the surfaces
 * that are deliberately NOT a deployment or a service — the eval arms, which
 * substitute their own host model and suppress the rest.
 */
export function runtimeToolModels(overrides: Partial<RuntimeToolModels> = {}): RuntimeToolModels {
  return {
    completionModelId: null,
    transcriptionModelId: null,
    groundednessModelId: null,
    rerankModelId: null,
    ...RUNTIME_POLICY_DEFAULTS,
    ...overrides,
  };
}

/**
 * The deployment's default models, as a runtime surface consumes them. One
 * round trip per surface build; the loads are single-row lookups on
 * `is_default` / `is_helper_default` flags.
 */
export async function resolveDeploymentRuntimeModels(): Promise<RuntimeToolModels> {
  const [completion, helper, transcription, rerank] = await Promise.all([
    loadDefaultCompletionModel(),
    loadDefaultHelperCompletionModel(),
    loadDefaultTranscriptionModel(),
    loadDefaultRerankModel(),
  ]);
  return {
    completionModelId: completion?.id ?? null,
    transcriptionModelId: transcription?.id ?? null,
    groundednessModelId: helper?.id ?? null,
    rerankModelId: rerank?.id ?? null,
    ...RUNTIME_POLICY_DEFAULTS,
  };
}

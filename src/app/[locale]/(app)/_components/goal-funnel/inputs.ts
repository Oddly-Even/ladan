import "server-only";

import { authzFromSession } from "@/lib/auth/authz";
import { listEmbeddingModelOptions } from "@/lib/providers/embedding-models";
import {
  listCompletionModels,
  loadDefaultHelperCompletionModel,
} from "@/lib/providers/completion-models";
import { resolveReachTargets, type ReachTargets } from "@/lib/commands/integrations";

export type GoalFunnelInputs = {
  /** Whether to render the funnel launchers at all (helper model present + can create). */
  canUse: boolean;
  availableModels: { id: string; name: string; providerLabel: string }[];
  defaultEmbeddingModelId?: string;
  /** Chat models for the embedded "test it" playground (empty ⇒ Test section hidden). */
  completionModels: { id: string; name: string }[];
  /** Configured downstream chat integrations the new space can be exposed to. */
  reachTargets: ReachTargets;
};

/**
 * Single server-side source of the goal funnel's inputs, fetched once in the app
 * layout and handed to `GoalFunnelProvider` so the wizard can open from anywhere
 * (⌘K, topbar, dashboard, collections) without each surface re-fetching. The
 * funnel needs a helper completion model (it drafts the proposal) and the
 * operator must be able to create collections.
 */
export async function loadGoalFunnelInputs(): Promise<GoalFunnelInputs> {
  const authz = await authzFromSession();
  const canCreate = authz.ability.can("create", "Collection");
  const helper = await loadDefaultHelperCompletionModel();
  const canUse = canCreate && helper !== null;

  if (!canUse) {
    return {
      canUse: false,
      availableModels: [],
      completionModels: [],
      reachTargets: { openwebui: [], eneo: [] },
    };
  }

  const [modelOptions, completionRows, reachTargets] = await Promise.all([
    listEmbeddingModelOptions(),
    listCompletionModels(),
    resolveReachTargets(authz),
  ]);

  return {
    canUse: true,
    availableModels: modelOptions.models,
    defaultEmbeddingModelId: modelOptions.defaultId,
    completionModels: completionRows.map((m) => ({ id: m.id, name: m.name })),
    reachTargets,
  };
}

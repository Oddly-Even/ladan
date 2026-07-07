import "server-only";

import { getLocale } from "next-intl/server";
import { authzFromSession } from "@/lib/auth/authz";
import type { AppLocale } from "@/i18n/routing";
import { listEmbeddingModelOptions } from "@/lib/providers/embedding-models";
import {
  listCompletionModelOptions,
  loadDefaultHelperCompletionModel,
} from "@/lib/providers/completion-models";
import { resolveReachTargets, type ReachTargets } from "@/lib/commands/integrations";
import { loadGoalExampleOverride } from "@/lib/goal-settings/store";
import { resolveGoalExamples } from "@/lib/goal-settings/defaults";
import type { GoalExample } from "@/lib/goal-settings/types";

export type GoalFunnelInputs = {
  /** Whether to render the funnel launchers at all (helper model present + can create). */
  canUse: boolean;
  availableModels: { id: string; name: string; providerLabel: string }[];
  defaultEmbeddingModelId?: string;
  /** Completion models for the capabilities step's uploaded-file chat-model picker. */
  completionModels: { id: string; name: string; providerLabel: string }[];
  defaultCompletionModelId?: string;
  /** Configured downstream chat integrations the new space can be exposed to. */
  reachTargets: ReachTargets;
  /** Operator-customizable starter example chips for step 1 (override ?? coded defaults). */
  goalExamples: GoalExample[];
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
      goalExamples: [],
    };
  }

  const locale = (await getLocale()) as AppLocale;
  const [modelOptions, completionOptions, reachTargets, goalExampleOverride] = await Promise.all([
    listEmbeddingModelOptions(),
    listCompletionModelOptions(),
    resolveReachTargets(authz),
    loadGoalExampleOverride(),
  ]);

  return {
    canUse: true,
    availableModels: modelOptions.models,
    defaultEmbeddingModelId: modelOptions.defaultId,
    completionModels: completionOptions.models,
    defaultCompletionModelId: completionOptions.defaultId,
    reachTargets,
    goalExamples: resolveGoalExamples(locale, goalExampleOverride),
  };
}

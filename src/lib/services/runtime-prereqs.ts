/**
 * Which runtime models a capability set needs, and whether THIS service's
 * resolved policy actually supplies them.
 *
 * Split out of the publish command so the same answer reaches two surfaces:
 * the publish gate (`RUNTIME_PREREQ_MISSING`, which refuses to ship a channel
 * whose tools would never materialize) and the preset cards on `/services/new`,
 * which tell an operator about a missing model BEFORE they build rather than at
 * the gate.
 *
 * The question is about the RESOLVED policy, not the deployment defaults: a
 * service that disables transcription, or pins a model that has since been
 * deleted, is exactly as unable to serve its audio tools as a deployment with
 * no transcription model at all. Answering from the defaults alone would let
 * such a service publish a surface missing the tools it declares.
 *
 * Source: src/lib/services/input-paths.ts (which prerequisites a capability
 * declares), src/lib/services/runtime-policy.ts (the resolver),
 * src/lib/commands/services.ts (the gate).
 */
import { loadDefaultEmbeddingModel } from "@/lib/providers/embedding-models";
import { resolveDeploymentRuntimeModels, type RuntimeToolModels } from "@/lib/runtime/policy";
import { resolveRuntimePrerequisites } from "@/lib/services/input-paths";
import { resolveServiceRuntimePolicy } from "@/lib/services/runtime-policy";

async function unsatisfied(
  capabilities: readonly string[],
  models: RuntimeToolModels,
): Promise<string[]> {
  const needed = resolveRuntimePrerequisites(capabilities);
  if (needed.length === 0) return [];
  // The file workbench embeds uploads with the deployment-default embedding
  // model; there is no per-service embedding axis (a collection's vectors are
  // bound to its own model, which is a different concern).
  const embedding = await loadDefaultEmbeddingModel();
  const present: Record<string, boolean> = {
    completion: models.completionModelId !== null,
    transcription: models.transcriptionModelId !== null,
    embedding: embedding !== null,
  };
  return [...new Set(needed)].filter((prereq) => !present[prereq]);
}

/**
 * The runtime prerequisites this SERVICE's capability set declares that its
 * resolved policy does not satisfy. Empty when everything the behavior needs
 * resolves to a model.
 */
export async function missingServiceRuntimePrerequisites(
  serviceId: string,
  capabilities: readonly string[],
): Promise<string[]> {
  return unsatisfied(capabilities, await resolveServiceRuntimePolicy(serviceId));
}

/**
 * The same question against the deployment defaults alone — for surfaces that
 * have no service yet, like the preset cards on `/services/new`.
 */
export async function missingRuntimePrerequisites(
  capabilities: readonly string[],
): Promise<string[]> {
  return unsatisfied(capabilities, await resolveDeploymentRuntimeModels());
}

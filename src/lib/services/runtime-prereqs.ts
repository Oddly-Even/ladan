/**
 * Which deployment models a capability set needs, and which of them are
 * actually registered.
 *
 * Split out of the publish command so the same answer reaches two surfaces:
 * the publish gate (`RUNTIME_PREREQ_MISSING`, which refuses to ship an endpoint
 * whose tools would never materialize) and the preset cards on `/services/new`,
 * which tell an operator about a missing default model BEFORE they build rather
 * than at the gate.
 *
 * Source: src/lib/services/input-paths.ts (which prerequisites a capability
 * declares), src/lib/commands/services.ts (the gate).
 */
import { loadDefaultEmbeddingModel } from "@/lib/providers/embedding-models";
import { resolveDeploymentRuntimeModels } from "@/lib/runtime/policy";
import { resolveRuntimePrerequisites } from "@/lib/services/input-paths";

/**
 * The runtime prerequisites this capability set declares that the deployment
 * does NOT satisfy. Empty when everything the behavior needs is registered.
 */
export async function missingRuntimePrerequisites(
  capabilities: readonly string[],
): Promise<string[]> {
  const needed = resolveRuntimePrerequisites(capabilities);
  if (needed.length === 0) return [];
  const [models, embedding] = await Promise.all([
    resolveDeploymentRuntimeModels(),
    loadDefaultEmbeddingModel(),
  ]);
  const present: Record<string, boolean> = {
    completion: models.completionModelId !== null,
    transcription: models.transcriptionModelId !== null,
    embedding: embedding !== null,
  };
  return [...new Set(needed)].filter((prereq) => !present[prereq]);
}

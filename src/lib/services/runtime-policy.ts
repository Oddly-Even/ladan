/**
 * Per-service runtime policy — the store, the resolver, and the validator.
 *
 * A service owns WHICH models and retrieval settings its channels run on; the
 * grant keeps owning WHAT they may reach. The two never mix: nothing in this
 * module reads or writes access.
 *
 * The normal case is no row at all, which resolves to the deployment defaults —
 * so a deployment that never touches this behaves exactly as it did before the
 * table existed. Each model axis is three-state (`inherit` / `disabled` /
 * `pinned`), because "off for this service" and "follow the default" are
 * different intents that a nullable model id cannot tell apart.
 *
 * Source: src/lib/runtime/policy.ts (the resolved shape every tool build
 * consumes), src/lib/db/schema.ts (`service_runtime_policy`),
 * docs/services.md.
 */
import { eq } from "drizzle-orm";

import { db } from "@/lib/db/client";
import { serviceRuntimePolicy } from "@/lib/db/schema";
import type { AuthorityTier } from "@/lib/authority/tiers";
import { evaluateModelOverData } from "@/lib/confidentiality/gate";
import { collectionMaxSensitivity } from "@/lib/confidentiality/sql";
import { maxSensitivity } from "@/lib/confidentiality/levels";
import { loadCompletionModel } from "@/lib/providers/completion-models";
import { loadRerankModel } from "@/lib/providers/rerank-models";
import { loadTranscriptionModel } from "@/lib/providers/transcription-models";
import { loadProviderCredential } from "@/lib/providers/credentials";
import {
  RUNTIME_POLICY_DEFAULTS,
  resolveDeploymentRuntimeModels,
  type RuntimeToolModels,
} from "@/lib/runtime/policy";
import type { RuntimePolicyMode } from "@/lib/runtime/policy-modes";
import { ServiceCommandError } from "./errors";
import { listServiceCollectionIds } from "./store";

export type ServiceRuntimePolicyRow = typeof serviceRuntimePolicy.$inferSelect;

/** One model axis as the operator declares it. */
export type ModelAxis = { mode: RuntimePolicyMode; modelId: string | null };

/** The stored policy, in the shape the commands and the UI speak. */
export type ServiceRuntimePolicy = {
  completion: ModelAxis;
  transcription: ModelAxis;
  groundedness: ModelAxis;
  rerank: ModelAxis;
  authorityFloor: AuthorityTier | null;
  noMix: boolean;
  groundednessSamplePercent: number | null;
  resultUi: boolean | null;
};

/** All-inherit: what a service with no policy row declares. */
export const INHERITED_POLICY: ServiceRuntimePolicy = {
  completion: { mode: "inherit", modelId: null },
  transcription: { mode: "inherit", modelId: null },
  groundedness: { mode: "inherit", modelId: null },
  rerank: { mode: "inherit", modelId: null },
  authorityFloor: null,
  noMix: false,
  groundednessSamplePercent: null,
  resultUi: null,
};

function rowToPolicy(row: ServiceRuntimePolicyRow): ServiceRuntimePolicy {
  return {
    completion: { mode: row.completionMode, modelId: row.completionModelId },
    transcription: { mode: row.transcriptionMode, modelId: row.transcriptionModelId },
    groundedness: { mode: row.groundednessMode, modelId: row.groundednessModelId },
    rerank: { mode: row.rerankMode, modelId: row.rerankModelId },
    authorityFloor: row.authorityFloor,
    noMix: row.noMix,
    groundednessSamplePercent: row.groundednessSamplePercent,
    resultUi: row.resultUi,
  };
}

/** The service's declared policy, or all-inherit when it has no row. */
export async function loadServiceRuntimePolicy(serviceId: string): Promise<ServiceRuntimePolicy> {
  const [row] = await db
    .select()
    .from(serviceRuntimePolicy)
    .where(eq(serviceRuntimePolicy.serviceId, serviceId));
  return row ? rowToPolicy(row) : INHERITED_POLICY;
}

/** Resolve one model axis against the deployment's default for that axis. */
function resolveAxis(axis: ModelAxis, deploymentDefault: string | null): string | null {
  switch (axis.mode) {
    case "disabled":
      return null;
    case "pinned":
      return axis.modelId;
    case "inherit":
      return deploymentDefault;
  }
}

/**
 * The concrete models + retrieval settings this service's channels run on:
 * the service's overrides merged over the deployment defaults. This is what
 * every runtime tool build consumes — a channel resolves it from its service
 * instead of calling `resolveDeploymentRuntimeModels` directly.
 */
export async function resolveServiceRuntimePolicy(serviceId: string): Promise<RuntimeToolModels> {
  const [deployment, policy] = await Promise.all([
    resolveDeploymentRuntimeModels(),
    loadServiceRuntimePolicy(serviceId),
  ]);
  return {
    completionModelId: resolveAxis(policy.completion, deployment.completionModelId),
    transcriptionModelId: resolveAxis(policy.transcription, deployment.transcriptionModelId),
    groundednessModelId: resolveAxis(policy.groundedness, deployment.groundednessModelId),
    rerankModelId: resolveAxis(policy.rerank, deployment.rerankModelId),
    authorityFloor: policy.authorityFloor,
    noMix: policy.noMix,
    groundednessSamplePercent:
      policy.groundednessSamplePercent ?? RUNTIME_POLICY_DEFAULTS.groundednessSamplePercent,
    resultUi: policy.resultUi ?? RUNTIME_POLICY_DEFAULTS.resultUi,
  };
}

/** Whether the service declares anything at all, for the "N overrides" summary. */
export function countPolicyOverrides(policy: ServiceRuntimePolicy): number {
  let n = 0;
  for (const axis of [
    policy.completion,
    policy.transcription,
    policy.groundedness,
    policy.rerank,
  ]) {
    if (axis.mode !== "inherit") n += 1;
  }
  if (policy.authorityFloor !== null) n += 1;
  if (policy.noMix) n += 1;
  if (policy.groundednessSamplePercent !== null) n += 1;
  if (policy.resultUi !== null) n += 1;
  return n;
}

type PinnedModel = { name: string; providerCredentialId: string };

/**
 * Load a pinned model of the given kind, refusing an id that does not exist or
 * points at the wrong kind. Every kind lives in its own table, so a wrong-kind
 * id simply fails to load — the error names the kind so the operator can tell a
 * typo from a mis-picked model.
 */
async function requirePinnedModel(
  kind: "completion" | "groundedness" | "transcription" | "rerank",
  modelId: string,
): Promise<PinnedModel> {
  const row =
    kind === "transcription"
      ? await loadTranscriptionModel(modelId)
      : kind === "rerank"
        ? await loadRerankModel(modelId)
        : await loadCompletionModel(modelId);
  if (!row) {
    throw new ServiceCommandError(
      "RUNTIME_POLICY_MODEL_MISSING",
      { kind, modelId },
      `the pinned ${kind} model ${modelId} is not registered (or is not a ${kind === "groundedness" ? "completion" : kind} model)`,
    );
  }
  return { name: row.name, providerCredentialId: row.providerCredentialId };
}

/**
 * Validate a policy before it is stored: every pinned model must exist, be the
 * right kind, and be cleared to process the service's most sensitive declared
 * content.
 *
 * The clearance check is the same Bell-LaPadula gate the rest of the console
 * uses (`evaluateModelOverData`), applied to the high-water sensitivity across
 * the service's knowledge spaces. Pinning a model whose credential may not
 * process that content is refused here rather than discovered at query time.
 */
export async function validateServiceRuntimePolicy(
  serviceId: string,
  policy: ServiceRuntimePolicy,
): Promise<void> {
  const pinned = (
    [
      ["completion", policy.completion],
      ["groundedness", policy.groundedness],
      ["transcription", policy.transcription],
      ["rerank", policy.rerank],
    ] as const
  ).filter(([, axis]) => axis.mode === "pinned" && axis.modelId !== null);
  if (pinned.length === 0) return;

  const models = await Promise.all(
    pinned.map(async ([kind, axis]) => ({
      kind,
      model: await requirePinnedModel(kind, axis.modelId!),
    })),
  );

  // High-water sensitivity across the service's declared knowledge. A service
  // with no knowledge (an ephemeral file/audio service) has no stored content
  // to clear a model against, so the gate has nothing to say.
  const collectionIds = await listServiceCollectionIds(serviceId);
  if (collectionIds.length === 0) return;
  const levels = await Promise.all(collectionIds.map((id) => collectionMaxSensitivity(id)));
  const sensitivity = levels.reduce((acc, level) => maxSensitivity(acc, level));

  for (const { kind, model } of models) {
    const credential = await loadProviderCredential(model.providerCredentialId);
    if (!credential) continue;
    const verdict = evaluateModelOverData(credential.dataLocality, sensitivity);
    if (!verdict.ok) {
      throw new ServiceCommandError(
        "RUNTIME_POLICY_MODEL_CLEARANCE",
        {
          kind,
          model: model.name,
          locality: verdict.locality,
          clearance: verdict.clearance,
          sensitivity: verdict.sensitivity,
        },
        `the pinned ${kind} model "${model.name}" runs on a ${verdict.locality} credential, cleared for ${verdict.clearance} content, but this service's knowledge holds ${verdict.sensitivity} content`,
      );
    }
  }
}

/** Write the service's policy (upsert), or delete the row when it is all-inherit. */
export async function saveServiceRuntimePolicy(
  serviceId: string,
  policy: ServiceRuntimePolicy,
): Promise<ServiceRuntimePolicy> {
  // An all-inherit policy IS "no row" — storing one would be a second way to
  // spell the default, and the "does this service override anything?" question
  // would stop being answerable by row existence alone.
  if (countPolicyOverrides(policy) === 0) {
    await db.delete(serviceRuntimePolicy).where(eq(serviceRuntimePolicy.serviceId, serviceId));
    return INHERITED_POLICY;
  }
  const values = {
    serviceId,
    completionMode: policy.completion.mode,
    completionModelId: policy.completion.mode === "pinned" ? policy.completion.modelId : null,
    transcriptionMode: policy.transcription.mode,
    transcriptionModelId:
      policy.transcription.mode === "pinned" ? policy.transcription.modelId : null,
    groundednessMode: policy.groundedness.mode,
    groundednessModelId: policy.groundedness.mode === "pinned" ? policy.groundedness.modelId : null,
    rerankMode: policy.rerank.mode,
    rerankModelId: policy.rerank.mode === "pinned" ? policy.rerank.modelId : null,
    authorityFloor: policy.authorityFloor,
    noMix: policy.noMix,
    groundednessSamplePercent: policy.groundednessSamplePercent,
    resultUi: policy.resultUi,
  };
  const [row] = await db
    .insert(serviceRuntimePolicy)
    .values(values)
    .onConflictDoUpdate({
      target: serviceRuntimePolicy.serviceId,
      set: { ...values, updatedAt: new Date() },
    })
    .returning();
  return rowToPolicy(row!);
}

/** Drop the service's policy row — back to deployment defaults on every axis. */
export async function clearServiceRuntimePolicy(serviceId: string): Promise<void> {
  await db.delete(serviceRuntimePolicy).where(eq(serviceRuntimePolicy.serviceId, serviceId));
}

/** Model kinds a service can pin, as the providers pages count them. */
export type PinnableModelKind = "completion" | "transcription" | "rerank";

/** The model ids one policy row pins for a given kind (a completion model can appear twice). */
function pinnedIdsForKind(row: ServiceRuntimePolicyRow, kind: PinnableModelKind): string[] {
  switch (kind) {
    case "transcription":
      return row.transcriptionModelId ? [row.transcriptionModelId] : [];
    case "rerank":
      return row.rerankModelId ? [row.rerankModelId] : [];
    case "completion":
      // A completion model can be pinned on either the synthesis axis or the
      // groundedness axis — both reference `completion_model`. Count the row
      // once per model, not once per axis.
      return [...new Set([row.completionModelId, row.groundednessModelId].filter((id) => id))].map(
        (id) => id!,
      );
  }
}

/** How many services pin a given model — the "in use" answer the providers commands need. */
export async function countServicesPinningModel(
  kind: PinnableModelKind,
  modelId: string,
): Promise<number> {
  const rows = await db.select().from(serviceRuntimePolicy);
  return rows.filter((row) => pinnedIdsForKind(row, kind).includes(modelId)).length;
}

/** Pin counts for every model of a kind, for the providers list (one query, not N). */
export async function listModelPinCounts(kind: PinnableModelKind): Promise<Map<string, number>> {
  const rows = await db.select().from(serviceRuntimePolicy);
  const counts = new Map<string, number>();
  for (const row of rows) {
    for (const id of pinnedIdsForKind(row, kind)) {
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  return counts;
}

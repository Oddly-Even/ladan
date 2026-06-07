/**
 * Evaluation commands — shared controller for `src/app/actions/evaluations.ts`
 * and the management MCP tools. Commands take already-validated input; the
 * eval-config / set / question / run schemas live here so both view layers
 * validate identically.
 */
import { z } from "zod";
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { listCollectionsByEmbeddingModel } from "@/lib/providers/collections";
import { enqueueEvalRun } from "@/lib/queue/eval-queue";
import {
  createEvalRun,
  createEvalSet,
  deleteEvalSet,
  deleteQuestion,
  getEvalSet,
  getLatestEvalRunProgress,
  updateEvalSet,
  upsertQuestion,
} from "@/lib/eval/store";
import { listEvalArmOptions, type EvalArmOptions } from "@/lib/eval/arm-options";
import { previewEvalSearch } from "@/lib/eval/preview";
import { cancelEvalRun } from "@/lib/eval/cancel-run";
import type { PreviewHit } from "@/lib/eval/types";
import { actorFields } from "./audit";

const PAGE_TYPE = z.enum(["e_service", "web_page", "file", "document", "feed_entry"]);

/**
 * One eval arm — a grant or endpoint + the tool to drive + per-arm overrides.
 * The runner resolves this to the concrete config a live consumer would get.
 */
export const EvalArmSchema = z.object({
  source: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("grant"), apiKeyId: z.uuid(), mcpServerId: z.uuid() }),
    z.object({ kind: z.literal("endpoint"), mcpServerId: z.uuid() }),
  ]),
  tool: z.enum(["search_knowledge", "deep_retrieve", "overview", "deep_research"]),
  params: z
    .object({
      mode: z.enum(["precise", "broad"]).optional(),
      topK: z.number().int().min(1).max(25).optional(),
      types: z.array(PAGE_TYPE).min(1).nullish(),
      maxHops: z.number().int().min(1).max(5).optional(),
      rerankOverride: z.uuid().nullish(),
    })
    .optional(),
  label: z.string().max(200).optional(),
});

export const CreateEvalSetShape = {
  embeddingModelId: z.uuid(),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).nullish(),
  matchGrain: z.enum(["document", "chunk"]),
};
export const CreateEvalSetSchema = z.object(CreateEvalSetShape);
export type CreateEvalSetInput = z.infer<typeof CreateEvalSetSchema>;

export const UpdateEvalSetShape = { name: z.string().min(1).max(200) };
export const UpdateEvalSetSchema = z.object(UpdateEvalSetShape);
export type UpdateEvalSetInput = z.infer<typeof UpdateEvalSetSchema>;

export const UpsertQuestionShape = {
  id: z.uuid().nullish(),
  evalSetId: z.uuid(),
  query: z.string().min(1).max(2000),
  expectedSourceIds: z.array(z.string().min(1)).max(100),
  expectedSources: z
    .array(
      z.object({
        id: z.string(),
        label: z.string(),
        url: z.string().optional(),
        note: z.string().optional(),
      }),
    )
    .optional(),
  referenceAnswer: z.string().max(8000).nullish(),
};
export const UpsertQuestionSchema = z.object(UpsertQuestionShape);
export type UpsertQuestionInput = z.infer<typeof UpsertQuestionSchema>;

export const DeleteQuestionShape = { id: z.uuid(), evalSetId: z.uuid() };
export const DeleteQuestionSchema = z.object(DeleteQuestionShape);
export type DeleteQuestionInput = z.infer<typeof DeleteQuestionSchema>;

export const PreviewSearchShape = {
  setId: z.uuid(),
  query: z.string().min(1).max(2000),
  topK: z.number().int().min(1).max(25).optional(),
};
export const PreviewSearchSchema = z.object(PreviewSearchShape);
export type PreviewSearchInput = z.infer<typeof PreviewSearchSchema>;

export const StartRunShape = {
  evalSetId: z.uuid(),
  armA: EvalArmSchema,
  armB: EvalArmSchema.nullish(),
  judgeCompletionModelId: z.uuid().nullish(),
};
export const StartRunSchema = z.object(StartRunShape);
export type StartRunInput = z.infer<typeof StartRunSchema>;

export const CancelRunShape = { runId: z.uuid(), setId: z.uuid() };
export const CancelRunSchema = z.object(CancelRunShape);
export type CancelRunInput = z.infer<typeof CancelRunSchema>;

export function createEvalSetCommand(authz: AuthzContext, input: CreateEvalSetInput) {
  authz.require("manage", "Evaluation");
  return withAudit(
    {
      action: "admin.eval_set.create",
      ...actorFields(authz),
      targetType: "eval_set",
      resolveTargetId: (r) => r.id,
      params: input,
    },
    () =>
      createEvalSet({
        embeddingModelId: input.embeddingModelId,
        name: input.name,
        description: input.description ?? null,
        matchGrain: input.matchGrain,
      }),
  );
}

export function updateEvalSetCommand(
  authz: AuthzContext,
  setId: string,
  input: UpdateEvalSetInput,
) {
  authz.require("manage", "Evaluation");
  return withAudit(
    {
      action: "admin.eval_set.update",
      ...actorFields(authz),
      targetType: "eval_set",
      targetId: setId,
      params: input,
    },
    async () => {
      const updated = await updateEvalSet(setId, input);
      if (!updated) throw new Error(`eval_set ${setId} not found`);
      return updated;
    },
  );
}

export function deleteEvalSetCommand(authz: AuthzContext, setId: string) {
  authz.require("manage", "Evaluation");
  return withAudit(
    {
      action: "admin.eval_set.delete",
      ...actorFields(authz),
      targetType: "eval_set",
      targetId: setId,
      params: { setId },
    },
    () => deleteEvalSet(setId),
  );
}

export function upsertQuestionCommand(authz: AuthzContext, input: UpsertQuestionInput) {
  authz.require("manage", "Evaluation");
  return withAudit(
    {
      action: "admin.eval_question.upsert",
      ...actorFields(authz),
      targetType: "eval_question",
      resolveTargetId: (r) => r.id,
      params: input,
    },
    () => upsertQuestion(input),
  );
}

export function deleteQuestionCommand(authz: AuthzContext, input: DeleteQuestionInput) {
  authz.require("manage", "Evaluation");
  return withAudit(
    {
      action: "admin.eval_question.delete",
      ...actorFields(authz),
      targetType: "eval_question",
      targetId: input.id,
      params: input,
    },
    () => deleteQuestion(input),
  );
}

export async function previewEvalSearchCommand(
  authz: AuthzContext,
  input: PreviewSearchInput,
): Promise<PreviewHit[]> {
  authz.require("manage", "Evaluation");
  const set = await getEvalSet(input.setId);
  if (!set) throw new Error(`eval_set ${input.setId} not found`);
  // Search the whole embedding-model universe — the same scope a grant/endpoint
  // on this model can reach, so expected sources can come from any collection.
  const collections = await listCollectionsByEmbeddingModel(set.embeddingModelId);
  return previewEvalSearch({
    collectionIds: collections.map((c) => c.id),
    embeddingModelId: set.embeddingModelId,
    grain: set.matchGrain,
    query: input.query,
    topK: input.topK,
  });
}

export function latestEvalRunCommand(authz: AuthzContext, setId: string) {
  authz.require("manage", "Evaluation");
  return getLatestEvalRunProgress(z.uuid().parse(setId));
}

/** Grants + endpoints + the eval tools each exposes, for the arm builder. */
export function listEvalArmOptionsCommand(authz: AuthzContext): Promise<EvalArmOptions> {
  authz.require("manage", "Evaluation");
  return listEvalArmOptions();
}

export function startEvalRunCommand(authz: AuthzContext, input: StartRunInput) {
  authz.require("manage", "Evaluation");
  return withAudit(
    {
      action: "admin.eval_run.start",
      ...actorFields(authz),
      targetType: "eval_run",
      resolveTargetId: (r) => r.id,
      params: input,
    },
    async () => {
      const run = await createEvalRun({
        evalSetId: input.evalSetId,
        armA: input.armA,
        armB: input.armB ?? null,
        judgeCompletionModelId: input.judgeCompletionModelId ?? null,
      });
      await enqueueEvalRun(run.id);
      return run;
    },
  );
}

export function cancelEvalRunCommand(authz: AuthzContext, input: CancelRunInput) {
  authz.require("manage", "Evaluation");
  return withAudit(
    {
      action: "admin.eval_run.cancel",
      ...actorFields(authz),
      targetType: "eval_run",
      targetId: input.runId,
      params: input,
    },
    async () => {
      const result = await cancelEvalRun(input.runId);
      return { result };
    },
  );
}

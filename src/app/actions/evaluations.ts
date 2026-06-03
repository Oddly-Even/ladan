"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireCan } from "@/lib/auth/authz";
import { withAudit } from "@/lib/audit/audited";
import { enqueueEvalRun } from "@/lib/queue/eval-queue";
import {
  createEvalRun,
  createEvalSet,
  deleteEvalSet,
  deleteQuestion,
  getEvalSet,
  getLatestEvalRunProgress,
  upsertQuestion,
} from "@/lib/eval/store";
import { previewEvalSearch } from "@/lib/eval/preview";
import { cancelEvalRun } from "@/lib/eval/cancel-run";
import type { PreviewHit } from "@/lib/eval/types";

const EvalConfigSchema = z.object({
  mode: z.enum(["precise", "broad"]),
  topK: z.number().int().min(1).max(25),
  types: z
    .array(z.enum(["e_service", "web_page", "file", "document", "feed_entry"]))
    .min(1)
    .nullish(),
  embeddingModelId: z.uuid().nullish(),
  rerankModelId: z.uuid().nullish(),
});

const CreateEvalSetSchema = z.object({
  collectionId: z.uuid(),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).nullish(),
  matchGrain: z.enum(["document", "chunk"]),
});

export async function createEvalSetAction(input: unknown) {
  await requireCan("manage", "Evaluation");
  const parsed = CreateEvalSetSchema.parse(input);
  return withAudit(
    {
      action: "admin.eval_set.create",
      targetType: "eval_set",
      resolveTargetId: (r) => r.id,
      params: parsed,
    },
    async () => {
      const created = await createEvalSet({
        collectionId: parsed.collectionId,
        name: parsed.name,
        description: parsed.description ?? null,
        matchGrain: parsed.matchGrain,
      });
      revalidatePath("/evaluations");
      return created;
    },
  );
}

export async function deleteEvalSetAction(setId: string) {
  await requireCan("manage", "Evaluation");
  return withAudit(
    {
      action: "admin.eval_set.delete",
      targetType: "eval_set",
      targetId: setId,
      params: { setId },
    },
    async () => {
      const result = await deleteEvalSet(setId);
      revalidatePath("/evaluations");
      return result;
    },
  );
}

const UpsertQuestionSchema = z.object({
  id: z.uuid().nullish(),
  evalSetId: z.uuid(),
  query: z.string().min(1).max(2000),
  expectedSourceIds: z.array(z.string().min(1)).max(100),
  expectedSources: z
    .array(z.object({ id: z.string(), label: z.string(), note: z.string().optional() }))
    .optional(),
});

export async function upsertQuestionAction(input: unknown) {
  await requireCan("manage", "Evaluation");
  const parsed = UpsertQuestionSchema.parse(input);
  return withAudit(
    {
      action: "admin.eval_question.upsert",
      targetType: "eval_question",
      resolveTargetId: (r) => r.id,
      params: parsed,
    },
    async () => {
      const result = await upsertQuestion(parsed);
      revalidatePath(`/evaluations/${parsed.evalSetId}`);
      return result;
    },
  );
}

export async function deleteQuestionAction(input: { id: string; evalSetId: string }) {
  await requireCan("manage", "Evaluation");
  const parsed = z.object({ id: z.uuid(), evalSetId: z.uuid() }).parse(input);
  return withAudit(
    {
      action: "admin.eval_question.delete",
      targetType: "eval_question",
      targetId: parsed.id,
      params: parsed,
    },
    async () => {
      const result = await deleteQuestion(parsed);
      revalidatePath(`/evaluations/${parsed.evalSetId}`);
      return result;
    },
  );
}

const PreviewSearchSchema = z.object({
  setId: z.uuid(),
  query: z.string().min(1).max(2000),
  topK: z.number().int().min(1).max(25).optional(),
});

/**
 * Run a search against the set's collection so the question editor can show
 * hits to pick from. Read-only preview — no audit; the embedding cost is
 * recorded by `searchKnowledge` itself (phase `search-embed`).
 */
export async function previewEvalSearchAction(input: unknown): Promise<PreviewHit[]> {
  await requireCan("manage", "Evaluation");
  const parsed = PreviewSearchSchema.parse(input);
  const set = await getEvalSet(parsed.setId);
  if (!set) throw new Error(`eval_set ${parsed.setId} not found`);
  return previewEvalSearch({
    collectionId: set.collectionId,
    grain: set.matchGrain,
    query: parsed.query,
    topK: parsed.topK,
  });
}

const StartRunSchema = z.object({
  evalSetId: z.uuid(),
  configA: EvalConfigSchema,
  configB: EvalConfigSchema.nullish(),
  judgeCompletionModelId: z.uuid().nullish(),
});

/** Poll target for the live-run banner — the latest run's progress, or null. */
export async function latestEvalRunAction(setId: string) {
  await requireCan("manage", "Evaluation");
  return getLatestEvalRunProgress(z.uuid().parse(setId));
}

export async function startEvalRunAction(input: unknown) {
  await requireCan("manage", "Evaluation");
  const parsed = StartRunSchema.parse(input);
  return withAudit(
    {
      action: "admin.eval_run.start",
      targetType: "eval_run",
      resolveTargetId: (r) => r.id,
      params: parsed,
    },
    async () => {
      const run = await createEvalRun({
        evalSetId: parsed.evalSetId,
        configA: parsed.configA,
        configB: parsed.configB ?? null,
        judgeCompletionModelId: parsed.judgeCompletionModelId ?? null,
      });
      await enqueueEvalRun(run.id);
      revalidatePath(`/evaluations/${parsed.evalSetId}`);
      return run;
    },
  );
}

export async function cancelEvalRunAction(input: { runId: string; setId: string }) {
  await requireCan("manage", "Evaluation");
  const parsed = z.object({ runId: z.uuid(), setId: z.uuid() }).parse(input);
  return withAudit(
    {
      action: "admin.eval_run.cancel",
      targetType: "eval_run",
      targetId: parsed.runId,
      params: parsed,
    },
    async () => {
      const result = await cancelEvalRun(parsed.runId);
      revalidatePath(`/evaluations/${parsed.setId}`);
      return { result };
    },
  );
}

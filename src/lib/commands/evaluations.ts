/**
 * Evaluation commands — shared controller for `src/app/actions/evaluations.ts`
 * and the management MCP tools. Commands take already-validated input; the
 * eval-config / set / question / run schemas live here so both view layers
 * validate identically.
 */
import { z } from "zod";
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import { enqueueEvalRun } from "@/lib/queue/eval-queue";
import {
  createEvalRun,
  createEvalSet,
  deleteEvalSet,
  deleteQuestion,
  getEvalSet,
  getEvalSetCollectionIds,
  getLatestEvalRunProgress,
  getRun,
  updateEvalSet,
  upsertQuestion,
} from "@/lib/eval/store";
// Type-only: a runtime import of arm-options pulls the MCP/materialize layer —
// and the management registry — back into this schema module, which the registry
// imports for `CreateEvalSetSchema`, forming an init cycle (TDZ on the const).
// The actual module is loaded lazily inside the commands below.
import type { EvalArmOptions, EvalSetGrantOption } from "@/lib/eval/arm-options";
import { previewEvalSearch } from "@/lib/eval/preview";
import { cancelEvalRun } from "@/lib/eval/cancel-run";
import { KNOWLEDGE_TOOL_KINDS } from "@/lib/eval/tool-categories";
import type { PreviewHit } from "@/lib/eval/types";
import { loadConfig } from "@/lib/config";
import { ServiceCommandError } from "@/lib/services/errors";
import { FORMAT_FAMILY_VALUES } from "@/lib/mcp/format-families";
import { resolveStoredRecipes } from "@/lib/recipes/resolve";
import { loadRecipeRows } from "@/lib/recipes/store";
import { argsFromBody } from "@/lib/recipes/args";
import { actorFields } from "./audit";

const PAGE_TYPE = z.enum(["e_service", "web_page", "file", "document", "feed_entry"]);

/**
 * A tool arm — a grant + the retrieval-ladder tool to drive directly +
 * per-arm overrides. The grant drives its derived runtime surface (the same
 * row-less build `/mcp/runtime/{channelRef}` serves); the runner resolves
 * this to the concrete config a live consumer would get.
 */
const ToolArmSchema = z.object({
  source: z.object({ kind: z.literal("grant"), apiKeyId: z.uuid() }),
  tool: z.enum(["search_knowledge", "deep_retrieve", "overview", "deep_research"]),
  params: z
    .object({
      mode: z.enum(["precise", "broad"]).optional(),
      topK: z.number().int().min(1).max(25).optional(),
      types: z.array(PAGE_TYPE).min(1).nullish(),
      tags: z
        .array(
          z
            .string()
            .min(1)
            .max(60)
            .regex(/^[a-z0-9][a-z0-9-]*$/),
        )
        .min(1)
        .max(16)
        .nullish(),
      formats: z.array(z.enum(FORMAT_FAMILY_VALUES)).min(1).nullish(),
      maxHops: z.number().int().min(1).max(5).optional(),
      rerankOverride: z.uuid().nullish(),
    })
    .optional(),
  label: z.string().max(200).optional(),
});

/**
 * An assistant arm — a host completion model gets the grant's real steering
 * prompt (or the override under A/B test) + the grant's WHOLE virtual tool
 * surface (its max access, like a provisioned integration) and CHOOSES which
 * tools to call. Grant-only, and no endpoint: the grant IS the scope.
 */
const AssistantArmSchema = z.object({
  source: z.object({ kind: z.literal("grant"), apiKeyId: z.uuid() }),
  tool: z.literal("assistant_chat"),
  assistant: z.object({
    hostCompletionModelId: z.uuid(),
    exposure: z.enum(["flat", "discovery"]),
    /** `null` = the grant's real generated steering prompt. */
    steeringPromptOverride: z.string().min(1).max(20_000).nullable(),
    maxSteps: z.number().int().min(1).max(24).optional(),
  }),
  label: z.string().max(200).optional(),
});

/** One eval arm — a directly-driven tool, or a simulated host-LLM assistant. */
export const EvalArmSchema = z.union([ToolArmSchema, AssistantArmSchema]);

export const CreateEvalSetShape = {
  collectionIds: z.array(z.uuid()).min(1),
  name: z.string().min(1).max(200),
  description: z.string().max(2000).nullish(),
  matchGrain: z.enum(["document", "chunk"]),
  /** Soft pointer to the grant this set was authored from (run-dialog default). */
  originGrantId: z.uuid().nullish(),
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
  /** Tool KINDS an assistant arm should route to (empty ⇒ don't score routing). */
  expectedTools: z
    .array(
      z.string().refine((k) => KNOWLEDGE_TOOL_KINDS.has(k), {
        message: "not a routable knowledge tool kind",
      }),
    )
    .max(10)
    .optional(),
  /** The correct assistant behavior is NO knowledge-tool call (chit-chat). */
  noToolExpected: z.boolean().optional(),
  /** Assistant arms send this recipe's built body instead of `query`. */
  recipeId: z.string().min(1).max(200).nullish(),
  recipeArgs: z.record(z.string(), z.string().max(2000)).nullish(),
};
export const UpsertQuestionSchema = z.object(UpsertQuestionShape).superRefine((v, ctx) => {
  if (v.noToolExpected && (v.expectedTools?.length ?? 0) > 0) {
    ctx.addIssue({
      code: "custom",
      path: ["noToolExpected"],
      message: "noToolExpected and expectedTools are mutually exclusive",
    });
  }
});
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

/** Which arm of a finished run becomes the service's live policy. */
export const PromoteArmSchema = z.object({
  runId: z.string().uuid().describe("The eval run whose arm should become live."),
  arm: z.enum(["a", "b"]).describe("Which arm of the run won."),
});
export type PromoteArmInput = z.infer<typeof PromoteArmSchema>;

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
        collectionIds: input.collectionIds,
        name: input.name,
        description: input.description ?? null,
        matchGrain: input.matchGrain,
        originGrantId: input.originGrantId ?? null,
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
  // Search the set's own collections — its authoring + scoring scope.
  const collectionIds = await getEvalSetCollectionIds(input.setId);
  return previewEvalSearch({
    collectionIds,
    grain: set.matchGrain,
    query: input.query,
    topK: input.topK,
  });
}

export function latestEvalRunCommand(authz: AuthzContext, setId: string) {
  authz.require("manage", "Evaluation");
  return getLatestEvalRunProgress(z.uuid().parse(setId));
}

/** Grants (eval-capable, with their collection ceiling) for the "test a grant" path. */
export async function listEvalGrantOptionsCommand(
  authz: AuthzContext,
): Promise<EvalSetGrantOption[]> {
  authz.require("manage", "Evaluation");
  // Lazy import to keep the MCP/materialize layer out of this module's static graph.
  const { listEvalSetGrantOptions } = await import("@/lib/eval/arm-options");
  return listEvalSetGrantOptions();
}

/** Grants + endpoints + the eval tools each exposes, for the arm builder. */
export async function listEvalArmOptionsCommand(authz: AuthzContext): Promise<EvalArmOptions> {
  authz.require("manage", "Evaluation");
  // Lazy import to keep the MCP/materialize layer out of this module's static
  // import graph (see the type-only import note at the top).
  const { listEvalArmOptions } = await import("@/lib/eval/arm-options");
  return listEvalArmOptions();
}

export const ExpectedToolOptionsShape = {
  /** Scope to the tools this grant actually exposes; null ⇒ the full catalog. */
  grantId: z.uuid().nullish(),
  /** Label locale; defaults to the wire default (sv). */
  locale: z.enum(["sv", "en"]).optional(),
};
export const ExpectedToolOptionsSchema = z.object(ExpectedToolOptionsShape);
export type ExpectedToolOptionsInput = z.infer<typeof ExpectedToolOptionsSchema>;

export type EvalExpectedToolOption = {
  kind: string;
  /** Localized operator-facing title (falls back to the raw kind). */
  title: string;
  /** Localized operator blurb, for the ⓘ popover. */
  description: string | null;
};

/**
 * The routable tool kinds a question's `expectedTools` can name, with
 * operator-facing labels — scoped to what the set's origin grant actually
 * exposes so the picker offers only reachable tools. Read-only, no audit.
 */
export async function listEvalExpectedToolOptionsCommand(
  authz: AuthzContext,
  input: ExpectedToolOptionsInput,
): Promise<EvalExpectedToolOption[]> {
  authz.require("manage", "Evaluation");
  // Lazy imports: effective-tools pulls the MCP/materialize layer (init-cycle
  // rule, see the type-only import note at the top).
  const [{ effectiveToolKindsForApiKey }, { defaultToolTitle }, { operatorToolDescription }] =
    await Promise.all([
      import("@/lib/mcp/effective-tools"),
      import("@/lib/mcp/i18n/tool-titles"),
      import("@/lib/mcp/i18n/tool-descriptions"),
    ]);
  const locale = input.locale ?? loadConfig().MCP_DEFAULT_LOCALE;
  const grantKinds = input.grantId ? await effectiveToolKindsForApiKey(input.grantId) : null;
  // Iterate KNOWLEDGE_TOOL_KINDS (not grantKinds) to keep the catalog's
  // curated order: ladder first, then reads, domain searches, tabular, files.
  return [...KNOWLEDGE_TOOL_KINDS]
    .filter((kind) => grantKinds === null || grantKinds.has(kind))
    .map((kind) => ({
      kind,
      title: defaultToolTitle(kind, locale) ?? kind,
      description: operatorToolDescription(kind, locale) ?? null,
    }));
}

export const GrantSteeringPromptShape = {
  apiKeyId: z.uuid(),
  exposure: z.enum(["flat", "discovery"]),
  /**
   * Only picks which synthesis tools materialize on the surface (never the
   * wording). Omitted ⇒ any registered completion model is used.
   */
  hostCompletionModelId: z.uuid().nullish(),
};
export const GrantSteeringPromptSchema = z.object(GrantSteeringPromptShape);
export type GrantSteeringPromptInput = z.infer<typeof GrantSteeringPromptSchema>;

/**
 * The generated steering prompt an assistant arm runs under when no override
 * is set — surfaced so the launch dialog's "custom variant" textarea prefills
 * with the real baseline. Read-only, no audit.
 */
export async function getGrantSteeringPromptCommand(
  authz: AuthzContext,
  input: GrantSteeringPromptInput,
): Promise<{ prompt: string }> {
  authz.require("manage", "Evaluation");
  // Lazy import: resolve-arm pulls the MCP/materialize layer (see note above).
  const [{ grantSteeringPromptForGrant }, { listCompletionModels }] = await Promise.all([
    import("@/lib/eval/resolve-arm"),
    import("@/lib/providers/completion-models"),
  ]);
  const hostCompletionModelId =
    input.hostCompletionModelId ?? (await listCompletionModels())[0]?.id;
  if (!hostCompletionModelId) {
    throw new Error("register a completion model first — the tool surface needs one");
  }
  return {
    prompt: await grantSteeringPromptForGrant({
      apiKeyId: input.apiKeyId,
      hostCompletionModelId,
      exposure: input.exposure,
    }),
  };
}

export type EvalRecipeOption = {
  id: string;
  title: string;
  command: string;
  body: string;
  /** `{{var}}` names derived from the body — the question editor renders one input per var. */
  vars: string[];
  requiresTools: string[];
};

/**
 * The resolved recipe catalog for recipe-backed eval questions, at the wire
 * default locale (what a downstream client gets). Read-only, no audit.
 */
export async function listEvalRecipeOptionsCommand(
  authz: AuthzContext,
): Promise<EvalRecipeOption[]> {
  authz.require("manage", "Evaluation");
  const recipes = resolveStoredRecipes(loadConfig().MCP_DEFAULT_LOCALE, await loadRecipeRows());
  return recipes.map((r) => ({
    id: r.id,
    title: r.title,
    command: r.command,
    body: r.body,
    vars: argsFromBody(r.body),
    requiresTools: r.requiresTools,
  }));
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

/**
 * Promote a run's winning arm into the service's live runtime policy.
 *
 * An eval measures a configuration; without this the operator reads the result
 * and then re-enters the winning reranker by hand on the service page, which is
 * exactly where a transcription error turns a measured win into an unmeasured
 * one. The arm's grant names the service, so the promotion targets the service
 * that grant is a channel of — an arm over a standalone grant has no service to
 * promote into and is refused.
 *
 * Only the axes the arm actually varied are written. `rerankOverride` is the
 * one A/B knob the arm shape carries today: an explicit model pins it, an
 * explicit null turns reranking off for the service, and an absent override
 * means the arm ran on whatever the service already resolves — nothing to
 * promote.
 */
export async function promoteEvalArmCommand(
  authz: AuthzContext,
  input: PromoteArmInput,
): Promise<{ serviceSlug: string; changed: string[] }> {
  authz.require("manage", "Evaluation");
  authz.require("update", "Service");
  authz.require("manage", "ApiKey");

  const run = await getRun(input.runId);
  if (!run) throw new Error(`eval_run ${input.runId} not found`);
  const arm = input.arm === "a" ? run.armA : run.armB;
  if (!arm) throw new Error(`run ${input.runId} has no arm ${input.arm}`);

  const { findServiceForGrant } = await import("@/lib/services/store");
  const owner = await findServiceForGrant(arm.source.apiKeyId);
  if (!owner) {
    throw new ServiceCommandError(
      "EVAL_ARM_NOT_SERVICE_OWNED",
      { arm: input.arm },
      "this arm runs on a standalone grant, so there is no service whose runtime policy it could become — run the arm against a service channel's grant instead",
    );
  }

  const params = arm.params ?? {};
  if (!("rerankOverride" in params)) {
    return { serviceSlug: owner.slug, changed: [] };
  }
  const rerankOverride = params.rerankOverride ?? null;
  const { setServiceRuntimePolicyCommand } = await import("./services");
  await setServiceRuntimePolicyCommand(authz, owner.slug, {
    rerank: rerankOverride ? { mode: "pinned", modelId: rerankOverride } : { mode: "disabled" },
  });
  return { serviceSlug: owner.slug, changed: ["rerank"] };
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

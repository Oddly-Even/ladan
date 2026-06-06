"use server";

/**
 * Web adapter for the declarative config engine — the same `plan` / `apply` /
 * `exportSpec` the management MCP tool and CLI use, behind the operator session.
 * Returns discriminated results (not thrown errors) so the client can surface
 * plan errors and the prune-confirmation gate cleanly.
 */
import { revalidatePath } from "next/cache";
import { authzFromSession } from "@/lib/auth/authz";
import {
  apply,
  exportSpec,
  plan,
  PruneNotConfirmedError,
  type ApplyResult,
  type Plan,
} from "@/lib/config-engine";
import { LadanConfigSpecSchema } from "@/lib/config-engine/spec";
import type { ConfigValidation } from "@/lib/config-engine";
import type { ConfigVersionRow } from "@/lib/config-engine/versions/store";
import {
  createDraftCommand,
  diffConfigVersionsCommand,
  discardDraftCommand,
  getConfigVersionCommand,
  getWorkingDraftCommand,
  listConfigVersionsCommand,
  promoteDraftCommand,
  updateDraftCommand,
  validateDraftCommand,
  type DraftUpdateResult,
  type PromoteResult,
  type ResourceDiff,
} from "@/lib/commands/config-versions";

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function planConfigAction(
  spec: unknown,
): Promise<{ ok: true; plan: Plan } | { ok: false; error: string }> {
  try {
    return { ok: true, plan: await plan(await authzFromSession(), spec) };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

export async function applyConfigAction(
  spec: unknown,
  prune: boolean,
): Promise<{ ok: true; result: ApplyResult } | { ok: false; error: string; needsPrune?: boolean }> {
  try {
    const result = await apply(await authzFromSession(), spec, { allowPrune: prune });
    // Apply can touch any resource — refresh the whole app tree.
    revalidatePath("/", "layout");
    return { ok: true, result };
  } catch (e) {
    if (e instanceof PruneNotConfirmedError) {
      return { ok: false, error: errMsg(e), needsPrune: true };
    }
    return { ok: false, error: errMsg(e) };
  }
}

export async function exportConfigAction(): Promise<
  { ok: true; json: string } | { ok: false; error: string }
> {
  try {
    return { ok: true, json: JSON.stringify(await exportSpec(await authzFromSession()), null, 2) };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

// --- versioned document: drafts + promote ---------------------------------

/** For the global banner: the working draft's id + seq, or null when none. */
export async function getWorkingDraftAction(): Promise<{ id: string; seq: number } | null> {
  try {
    const draft = await getWorkingDraftCommand(await authzFromSession());
    return draft ? { id: draft.id, seq: draft.seq } : null;
  } catch {
    return null;
  }
}

export async function listConfigVersionsAction(): Promise<
  { ok: true; versions: ConfigVersionRow[] } | { ok: false; error: string }
> {
  try {
    return { ok: true, versions: await listConfigVersionsCommand(await authzFromSession()) };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

export async function getConfigVersionAction(
  id: string,
): Promise<{ ok: true; version: ConfigVersionRow | null } | { ok: false; error: string }> {
  try {
    return { ok: true, version: await getConfigVersionCommand(await authzFromSession(), id) };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

export async function createDraftAction(
  input: { forkFromActive?: boolean; label?: string } = {},
): Promise<{ ok: true; version: ConfigVersionRow } | { ok: false; error: string }> {
  try {
    return { ok: true, version: await createDraftCommand(await authzFromSession(), input) };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

export async function updateDraftAction(
  id: string,
  spec: unknown,
): Promise<{ ok: true; result: DraftUpdateResult } | { ok: false; error: string }> {
  try {
    // Pass the raw spec through — a structurally-invalid draft is saved and its
    // issues reported (validation lives in the command), not rejected here.
    return { ok: true, result: await updateDraftCommand(await authzFromSession(), id, spec) };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

export async function validateDraftAction(
  id: string,
): Promise<{ ok: true; validation: ConfigValidation } | { ok: false; error: string }> {
  try {
    return { ok: true, validation: await validateDraftCommand(await authzFromSession(), id) };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

export async function promoteDraftAction(
  id: string,
  prune: boolean,
  resolvedSpec?: unknown,
): Promise<
  { ok: true; result: PromoteResult } | { ok: false; error: string; needsPrune?: boolean }
> {
  try {
    const result = await promoteDraftCommand(await authzFromSession(), id, {
      prune,
      ...(resolvedSpec !== undefined
        ? { resolvedSpec: LadanConfigSpecSchema.parse(resolvedSpec) }
        : {}),
    });
    // Promote converges any resource — refresh the whole app tree.
    revalidatePath("/", "layout");
    return { ok: true, result };
  } catch (e) {
    if (e instanceof PruneNotConfirmedError) {
      return { ok: false, error: errMsg(e), needsPrune: true };
    }
    return { ok: false, error: errMsg(e) };
  }
}

export async function discardDraftAction(
  id: string,
): Promise<{ ok: true; found: boolean } | { ok: false; error: string }> {
  try {
    const { found } = await discardDraftCommand(await authzFromSession(), id);
    return { ok: true, found };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

export async function diffConfigVersionsAction(
  aId: string,
  bId: string,
): Promise<{ ok: true; diff: ResourceDiff[] } | { ok: false; error: string }> {
  try {
    return { ok: true, diff: await diffConfigVersionsCommand(await authzFromSession(), aId, bId) };
  } catch (e) {
    return { ok: false, error: errMsg(e) };
  }
}

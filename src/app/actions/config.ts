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

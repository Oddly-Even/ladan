/**
 * Runtime configuration for a derived tool surface.
 *
 * A runtime surface answers three questions independently: WHAT it may reach
 * (the grant's ceiling), WHICH activities it may perform (the grant's
 * capabilities), and WHICH models the gated tools run on. Only the third lives
 * here — access never travels through this module.
 *
 * Today the models are deployment defaults: one registered default completion
 * model, one registered default transcription model, for every channel on the
 * instance. That is the deliberate v1 scope — no per-service or per-channel
 * model pinning, no `runtime_profile` table. `RuntimeToolModels` is the seam a
 * per-service profile plugs into later: resolve it from the service row instead
 * of the deployment, and nothing downstream changes.
 *
 * Either model can be absent — a deployment with no default completion model is
 * a legitimate state (retrieval-only). The surface degrades by omitting the
 * tools that need the missing model, the same way audio tools disappear without
 * a transcription model.
 *
 * Source: src/lib/runtime/surface.ts (the consumer), docs/runtime-endpoint.md.
 */
import {
  loadDefaultCompletionModel,
  loadDefaultHelperCompletionModel,
} from "@/lib/providers/completion-models";
import { loadDefaultTranscriptionModel } from "@/lib/providers/transcription-models";

/** The models a runtime tool surface builds its gated tools on. Null ⇒ omit those tools. */
export type RuntimeToolModels = {
  /** Synthesis model (deep_retrieve / overview / deep_research / file qa + summarize). */
  completionModelId: string | null;
  /** Speech-to-text model; its presence is what surfaces the audio tools at all. */
  transcriptionModelId: string | null;
  /**
   * Groundedness scorer model (overview / deep_research / file qa). The
   * deployment's helper-default completion model — the template generation's
   * per-endpoint groundedness pins have no runtime counterpart. Null ⇒ the
   * synthesis tools run without groundedness scoring, exactly like a template
   * server with no groundedness model configured.
   */
  groundednessModelId: string | null;
};

/**
 * The deployment's default models, as a runtime surface consumes them. One
 * round trip per surface build; the loads are single-row lookups on
 * `is_default` / `is_helper_default` flags.
 */
export async function resolveDeploymentRuntimeModels(): Promise<RuntimeToolModels> {
  const [completion, helper, transcription] = await Promise.all([
    loadDefaultCompletionModel(),
    loadDefaultHelperCompletionModel(),
    loadDefaultTranscriptionModel(),
  ]);
  return {
    completionModelId: completion?.id ?? null,
    transcriptionModelId: transcription?.id ?? null,
    groundednessModelId: helper?.id ?? null,
  };
}

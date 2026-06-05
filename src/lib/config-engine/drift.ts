/**
 * configDrift() — is the live deployment still what the active config document
 * says it should be? Makes the "tables are a derived projection" invariant
 * OBSERVABLE: plan the active document against live state; if it doesn't reduce
 * to all-no-op, something mutated a config table out-of-band (the model-migration
 * cutover is the one sanctioned source — see docs/declarative-config.md).
 *
 * Plan is the right signal (not a hash compare): it diffs by natural key through
 * the adapters, so it ignores secret-ref REPRESENTATION (placeholder vs promoted)
 * and field-default noise, and reports exactly which resources diverged.
 *
 * Source: src/lib/config-engine/plan.ts.
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import { plan, type Plan } from "./plan";
import type { LadanConfigSpec } from "./spec";

export type ConfigDriftResult = {
  /** False when no version is active yet (nothing to drift from). */
  hasActive: boolean;
  /** True when live diverges from the active document (excludes prune-only deletes). */
  drifted: boolean;
  /** The plan of the active document vs live; null when no active version. */
  plan: Plan | null;
};

export async function configDrift(
  authz: AuthzContext,
  activeSpec: LadanConfigSpec | null,
): Promise<ConfigDriftResult> {
  if (!activeSpec) return { hasActive: false, drifted: false, plan: null };
  const p = await plan(authz, activeSpec);
  // create  → the document says a resource should exist that live is missing.
  // update  → a live row diverged from the document's desired shape.
  // errors  → the document no longer applies cleanly to live (e.g. an immutable
  //           field changed under it — the migration cutover surfaces here).
  // deletes are prune-scope only and not drift.
  const drifted = p.summary.create > 0 || p.summary.update > 0 || p.errors.length > 0;
  return { hasActive: true, drifted, plan: p };
}

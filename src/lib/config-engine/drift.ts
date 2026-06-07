/**
 * Config health for the document-backed runtime model. The old drift check
 * compared active config against relational config rows; now those rows are
 * anchors/state, so health reports whether the active document is valid and
 * whether every required runtime anchor exists.
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import { getActiveConfigRegistry, type RegistryIssue } from "./active-registry";

export type ConfigDriftResult = {
  /** False when no version is active yet. */
  hasActive: boolean;
  /** Kept for API compatibility. True means config health has error issues. */
  drifted: boolean;
  /** Projection plans are no longer produced by health checks. */
  plan: null;
  issues: RegistryIssue[];
  cache: {
    generatedAt: number;
    expiresAt: number;
    ttlMs: number;
  } | null;
};

export async function configDrift(_authz: AuthzContext): Promise<ConfigDriftResult> {
  const registry = await getActiveConfigRegistry();
  const hasActive = registry.activeVersion !== null;
  const drifted = registry.issues.some((issue) => issue.severity === "error");
  return {
    hasActive,
    drifted,
    plan: null,
    issues: registry.issues,
    cache: hasActive
      ? {
          generatedAt: registry.generatedAt,
          expiresAt: registry.expiresAt,
          ttlMs: Math.max(0, registry.expiresAt - registry.generatedAt),
        }
      : null,
  };
}

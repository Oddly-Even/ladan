/**
 * validateConfig() — one place that answers "exactly what's wrong with this
 * config, and where". It layers three checks and returns LOCATED issues:
 *
 *  1. Structural (zod): missing/typed fields, with a dotted `path` into the spec
 *     (e.g. `embeddingModels.0.dim`). A structurally-invalid spec stops here —
 *     `plan` is null because the engine can't reason about it yet.
 *  2. Semantic (plan): unresolved references, duplicate keys, >1 default,
 *     immutable-field changes — the engine's `plan.errors`, classified by kind.
 *  3. Secrets: a create that needs a secret (e.g. a provider's `apiKeyRef`) but
 *     doesn't carry one — a WARNING on a draft (supply it at promote), promoted
 *     to a blocking error by `promote` when the applied spec still lacks it.
 *
 * `ok` is true when there are no error-severity issues. Drafts may be saved
 * while not ok; only a fully-ok spec promotes.
 *
 * Source: src/lib/config-engine/{plan,registry}.ts; spec.ts (the schema).
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import { LadanConfigSpecSchema, type LadanConfigSpec } from "./spec";
import { plan, type Plan } from "./plan";
import { ENGINE_ADAPTERS } from "./registry";

export type ConfigIssueSeverity = "error" | "warning";
export type ConfigIssueKind =
  | "structural"
  | "reference"
  | "duplicate"
  | "default"
  | "immutable"
  | "secret"
  | "other";

export type ConfigIssue = {
  /** Dotted path into the spec, or "" when the message itself locates it. */
  path: string;
  severity: ConfigIssueSeverity;
  kind: ConfigIssueKind;
  message: string;
};

export type ConfigValidation = {
  /** No error-severity issues — the spec is safe to promote. */
  ok: boolean;
  issues: ConfigIssue[];
  /** The plan vs live state; null when the spec is structurally invalid. */
  plan: Plan | null;
};

function classifyPlanError(message: string): ConfigIssueKind {
  if (message.includes("references missing")) return "reference";
  if (message.includes("duplicate") || message.includes("ambiguous")) return "duplicate";
  if (message.includes("more than one") || message.includes("default")) return "default";
  if (message.includes("immutable")) return "immutable";
  return "other";
}

export async function validateConfig(
  authz: AuthzContext,
  rawSpec: unknown,
): Promise<ConfigValidation> {
  const parsed = LadanConfigSpecSchema.safeParse(rawSpec);
  if (!parsed.success) {
    const issues: ConfigIssue[] = parsed.error.issues.map((i) => ({
      path: i.path.join("."),
      severity: "error",
      kind: "structural",
      message: i.message,
    }));
    return { ok: false, issues, plan: null };
  }

  const spec = parsed.data;
  const p = await plan(authz, spec);
  const issues: ConfigIssue[] = p.errors.map((message) => ({
    path: "",
    severity: "error",
    kind: classifyPlanError(message),
    message,
  }));
  issues.push(...secretWarnings(spec, p));

  const ok = issues.every((i) => i.severity !== "error");
  return { ok, issues, plan: p };
}

/**
 * For every CREATE the plan would run, a secret the resource needs but the spec
 * doesn't carry — surfaced as a warning ("supply at promote"). `missingCreateSecrets`
 * turns the same check into blocking errors for promote.
 */
function secretWarnings(spec: LadanConfigSpec, p: Plan): ConfigIssue[] {
  return collectMissingSecrets(spec, p).map(({ path, label, type, key }) => ({
    path,
    severity: "warning",
    kind: "secret",
    message: `${type} "${key}": ${label} must be supplied at promote (no ref in the draft)`,
  }));
}

/** Blocking version for promote: a create that still lacks a required secret. */
export function missingCreateSecrets(spec: LadanConfigSpec, p: Plan): ConfigIssue[] {
  return collectMissingSecrets(spec, p).map(({ path, label, type, key }) => ({
    path,
    severity: "error",
    kind: "secret",
    message: `${type} "${key}": ${label} is required to create — provide its secret to promote`,
  }));
}

function collectMissingSecrets(
  spec: LadanConfigSpec,
  p: Plan,
): Array<{ path: string; label: string; type: string; key: string }> {
  const adapterByType = new Map(ENGINE_ADAPTERS.map((a) => [a.type, a]));
  const out: Array<{ path: string; label: string; type: string; key: string }> = [];
  for (const action of p.actions) {
    if (action.action !== "create") continue;
    const adapter = adapterByType.get(action.type);
    if (!adapter?.requiredSecrets) continue;
    const entry = ((spec[action.type] as unknown[]) ?? []).find(
      (s) => adapter.specKey(s) === action.key,
    );
    if (entry === undefined) continue;
    for (const req of adapter.requiredSecrets(entry)) {
      if (!req.present) {
        out.push({
          path: `${action.type}.${action.key}.${req.field}`,
          label: req.label,
          type: adapter.label,
          key: action.key,
        });
      }
    }
  }
  return out;
}

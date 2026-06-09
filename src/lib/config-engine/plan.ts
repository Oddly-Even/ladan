/**
 * plan(spec) — compute the delta between a desired-state spec and the live DB,
 * per resource, by natural key. No writes. apply() executes a plan; a dry-run
 * returns it for preview.
 *
 * Pairing is uniform: a spec entry and a live row match when
 * `specKey(s) === actualKey(a, ctx)`. Most rows key on a row-local field
 * (slug/url/name); models resolve their provider FK to a natural key via ctx
 * (hence actualKey takes ctx). `diff` may throw for immutable-field changes and
 * ctx ref-resolution may throw for unresolved references — both are collected as
 * plan errors (a plan with errors is not safe to apply) rather than aborting.
 *
 * Engine-level concerns the adapters delegate here:
 *   - api_key.name is not DB-unique → duplicate live keys are flagged ambiguous.
 *   - universal endpoints are auto-provisioned infra (one per embedding model,
 *     minted by collection creation), so they are never declared in a spec and
 *     are excluded from the mcpServers prune set.
 *   - prune (delete of rows absent from the spec) only applies to resource types
 *     listed in `managed.prune`, and never to `externallyManaged` rows when
 *     `protectExternallyManaged` is set.
 *
 * Source: src/lib/config-engine/{apply,format}.ts; registry.ts (adapter order).
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import { type ManagedResourceType } from "./spec";
import { expandSpec } from "./modules";
import { buildResolveCtx } from "./ctx";
import { ENGINE_ADAPTERS, type AnyResourceAdapter } from "./registry";

export type PlanActionKind = "create" | "update" | "delete" | "no-op";

export type PlanAction = {
  type: ManagedResourceType;
  label: string;
  key: string;
  action: PlanActionKind;
  changedFields?: string[];
  /** True for deletes driven by prune (row absent from the spec). */
  prune?: boolean;
};

export type Plan = {
  actions: PlanAction[];
  summary: { create: number; update: number; delete: number; noop: number };
  deletes: PlanAction[];
  errors: string[];
};

const errMsg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

export async function plan(authz: AuthzContext, rawSpec: unknown): Promise<Plan> {
  const spec = expandSpec(rawSpec);
  const ctx = await buildResolveCtx();
  const actions: PlanAction[] = [];
  const errors: string[] = [];

  // First pass: snapshot live rows per type (needed for cross-type rules).
  const actualsByType = new Map<ManagedResourceType, unknown[]>();
  for (const adapter of ENGINE_ADAPTERS) {
    actualsByType.set(adapter.type, await adapter.list(authz));
  }

  for (const adapter of ENGINE_ADAPTERS) {
    const isMcp = adapter.type === "mcpServers";
    const specEntries = (spec[adapter.type] as unknown[]) ?? [];
    const actuals = actualsByType.get(adapter.type) ?? [];

    const specByKey = new Map<string, unknown>();
    for (const s of specEntries) {
      const k = adapter.specKey(s);
      if (specByKey.has(k)) errors.push(`${adapter.label} "${k}": duplicate entry in spec`);
      specByKey.set(k, s);
    }

    const actualByKey = new Map<string, unknown>();
    const ambiguous = new Set<string>();
    for (const a of actuals) {
      const k = safeKey(adapter, a, ctx, errors);
      if (k === null) continue;
      if (actualByKey.has(k)) ambiguous.add(k);
      actualByKey.set(k, a);
    }
    for (const k of ambiguous) {
      errors.push(`${adapter.label} "${k}": multiple live rows share this natural key (ambiguous)`);
    }

    for (const [key, s] of specByKey) {
      const a = actualByKey.get(key);
      if (a === undefined) {
        actions.push({ type: adapter.type, label: adapter.label, key, action: "create" });
        continue;
      }
      try {
        const changed = adapter.diff(s, a, ctx);
        actions.push({
          type: adapter.type,
          label: adapter.label,
          key,
          action: changed.length > 0 ? "update" : "no-op",
          changedFields: changed.length > 0 ? changed : undefined,
        });
      } catch (e) {
        errors.push(`${adapter.label} "${key}": ${errMsg(e)}`);
      }
    }

    const pruneThisType = spec.managed.prune.includes(adapter.type);
    for (const [key, a] of actualByKey) {
      if (specByKey.has(key)) continue;
      if (!pruneThisType) continue;
      if (spec.managed.protectExternallyManaged && adapter.isExternallyManaged(a)) continue;
      // Universal endpoints are auto-provisioned infra, not declared in a spec.
      if (isMcp && isUniversalEndpoint(a)) continue;
      actions.push({
        type: adapter.type,
        label: adapter.label,
        key,
        action: "delete",
        prune: true,
      });
    }
  }

  // At most one default (and helper default) per model family.
  checkSingleFlag(spec.embeddingModels, "default", "embedding model", errors);
  checkSingleFlag(spec.completionModels, "default", "completion model", errors);
  checkSingleFlag(spec.completionModels, "helperDefault", "completion model helper", errors);
  checkSingleFlag(spec.rerankModels, "default", "rerank model", errors);
  checkSingleFlag(spec.transcriptionModels, "default", "transcription model", errors);

  const summary = {
    create: actions.filter((a) => a.action === "create").length,
    update: actions.filter((a) => a.action === "update").length,
    delete: actions.filter((a) => a.action === "delete").length,
    noop: actions.filter((a) => a.action === "no-op").length,
  };
  return { actions, summary, deletes: actions.filter((a) => a.action === "delete"), errors };
}

function safeKey(
  adapter: AnyResourceAdapter,
  a: unknown,
  ctx: Awaited<ReturnType<typeof buildResolveCtx>>,
  errors: string[],
): string | null {
  try {
    return adapter.actualKey(a, ctx);
  } catch (e) {
    errors.push(`${adapter.label}: cannot key a live row: ${errMsg(e)}`);
    return null;
  }
}

function checkSingleFlag(
  models: Array<Record<string, unknown>>,
  flag: string,
  label: string,
  errors: string[],
): void {
  if (models.filter((m) => m[flag] === true).length > 1) {
    errors.push(`${label}: more than one ${flag} in spec (at most one allowed)`);
  }
}

// Universal endpoints are auto-provisioned infra (one per embedding model),
// owned by collection lifecycle — never pruned by the declarative engine.
function isUniversalEndpoint(a: unknown): boolean {
  return (a as { kind?: string }).kind === "universal";
}

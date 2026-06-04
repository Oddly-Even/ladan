/**
 * apply(spec) — converge the DB to a desired-state spec. Computes a plan, then,
 * unless dry-run, executes it: create + update in forward dependency order
 * (provider creds → models → collections → crawl sources → mcp servers → api
 * keys), a default-flip pass for the model "one default per family" singletons,
 * then deletes in reverse order (gated behind `allowPrune`).
 *
 * There is no outer transaction — each command owns its own tx + audit; apply is
 * sequenced, fail-fast, and convergent on re-run (a re-applied spec plans to all
 * no-ops). `ctx` is rebuilt per phase so a phase sees ids minted by earlier ones.
 *
 * Source: src/lib/config-engine/{plan,registry,ctx}.ts; adapters/**.
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import { type LadanConfigSpec } from "./spec";
import { expandSpec } from "./modules";
import { buildResolveCtx } from "./ctx";
import { ENGINE_ADAPTERS, type AnyResourceAdapter } from "./registry";
import { plan, type Plan } from "./plan";
import type { NewSecret, ResolveCtx, SecretSink } from "./resource-adapter";
import {
  embeddingModelsAdapter,
  completionModelsAdapter,
  rerankModelsAdapter,
  transcriptionModelsAdapter,
} from "./adapters/models";
import {
  setEmbeddingModelDefaultCommand,
  setCompletionModelDefaultCommand,
  setCompletionModelHelperDefaultCommand,
  setRerankModelDefaultCommand,
  setTranscriptionModelDefaultCommand,
} from "@/lib/commands/providers";

export class InvalidPlanError extends Error {
  constructor(readonly errors: string[]) {
    super(
      `config plan has ${errors.length} error(s):\n${errors.map((e) => `  - ${e}`).join("\n")}`,
    );
    this.name = "InvalidPlanError";
  }
}

export class PruneNotConfirmedError extends Error {
  constructor(readonly deletes: Plan["deletes"]) {
    super(
      `apply would destroy ${deletes.length} resource(s); re-run with prune enabled to confirm`,
    );
    this.name = "PruneNotConfirmedError";
  }
}

export type ApplyResult = {
  plan: Plan;
  applied: boolean;
  /** One-time secrets minted during create (e.g. api-key tokens). Show once. */
  newSecrets: NewSecret[];
};

export type ApplyOptions = { dryRun?: boolean; allowPrune?: boolean };

export async function apply(
  authz: AuthzContext,
  rawSpec: unknown,
  opts: ApplyOptions = {},
): Promise<ApplyResult> {
  const spec = expandSpec(rawSpec);
  const p = await plan(authz, spec);
  if (p.errors.length > 0) throw new InvalidPlanError(p.errors);
  if (opts.dryRun) return { plan: p, applied: false, newSecrets: [] };
  if (p.deletes.length > 0 && !opts.allowPrune) throw new PruneNotConfirmedError(p.deletes);

  const newSecrets: NewSecret[] = [];
  const sink: SecretSink = { record: (s) => newSecrets.push(s) };

  for (const adapter of ENGINE_ADAPTERS) {
    const acts = p.actions.filter(
      (a) => a.type === adapter.type && (a.action === "create" || a.action === "update"),
    );
    if (acts.length === 0) continue;
    const ctx = await buildResolveCtx();
    const specByKey = indexSpecByKey(adapter, spec);
    const actualByKey = await indexActualByKey(adapter, authz, ctx);
    for (const act of acts) {
      const s = specByKey.get(act.key);
      if (s === undefined) continue;
      const a = actualByKey.get(act.key);
      if (a === undefined) await adapter.create(authz, s, ctx, sink);
      else await adapter.update(authz, s, a, ctx);
    }
  }

  await applyDefaults(authz, spec);

  for (const adapter of [...ENGINE_ADAPTERS].reverse()) {
    const dels = p.deletes.filter((d) => d.type === adapter.type);
    if (dels.length === 0) continue;
    const ctx = await buildResolveCtx();
    const actualByKey = await indexActualByKey(adapter, authz, ctx);
    for (const d of dels) {
      const a = actualByKey.get(d.key);
      if (a !== undefined) await adapter.delete(authz, a);
    }
  }

  return { plan: p, applied: true, newSecrets };
}

function indexSpecByKey(adapter: AnyResourceAdapter, spec: LadanConfigSpec): Map<string, unknown> {
  const m = new Map<string, unknown>();
  for (const s of (spec[adapter.type] as unknown[]) ?? []) m.set(adapter.specKey(s), s);
  return m;
}

async function indexActualByKey(
  adapter: AnyResourceAdapter,
  authz: AuthzContext,
  ctx: ResolveCtx,
): Promise<Map<string, unknown>> {
  const m = new Map<string, unknown>();
  for (const a of await adapter.list(authz)) m.set(adapter.actualKey(a, ctx), a);
  return m;
}

/**
 * Reconcile the model "one default per family" singletons. Each set*Default
 * command clears the previous default, so we only call it when the desired
 * default isn't already set. No spec default ⇒ leave the current one untouched.
 */
async function applyDefaults(authz: AuthzContext, spec: LadanConfigSpec): Promise<void> {
  const ctx = await buildResolveCtx();
  await setDefault(
    authz,
    ctx,
    embeddingModelsAdapter,
    spec.embeddingModels,
    "default",
    "isDefault",
    setEmbeddingModelDefaultCommand,
  );
  await setDefault(
    authz,
    ctx,
    completionModelsAdapter,
    spec.completionModels,
    "default",
    "isDefault",
    setCompletionModelDefaultCommand,
  );
  await setDefault(
    authz,
    ctx,
    completionModelsAdapter,
    spec.completionModels,
    "helperDefault",
    "isHelperDefault",
    setCompletionModelHelperDefaultCommand,
  );
  await setDefault(
    authz,
    ctx,
    rerankModelsAdapter,
    spec.rerankModels,
    "default",
    "isDefault",
    setRerankModelDefaultCommand,
  );
  await setDefault(
    authz,
    ctx,
    transcriptionModelsAdapter,
    spec.transcriptionModels,
    "default",
    "isDefault",
    setTranscriptionModelDefaultCommand,
  );
}

async function setDefault(
  authz: AuthzContext,
  ctx: ResolveCtx,
  adapter: AnyResourceAdapter,
  specs: Array<Record<string, unknown>>,
  flag: string,
  actualFlag: string,
  command: (authz: AuthzContext, id: string) => Promise<unknown>,
): Promise<void> {
  const wanted = specs.find((m) => m[flag] === true);
  if (!wanted) return;
  const key = adapter.specKey(wanted);
  const rows = (await adapter.list(authz)) as Array<Record<string, unknown>>;
  const row = rows.find((a) => adapter.actualKey(a, ctx) === key);
  if (row && row[actualFlag] !== true) await command(authz, row.id as string);
}

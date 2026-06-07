/**
 * apply(spec) — validate an inline config document, ensure the minimal runtime
 * anchor/secret rows it needs, then store it as the new active config version.
 * Runtime config is read from the active document registry; table writes here
 * exist for FKs, secret storage, operational state, and compatibility while
 * remaining readers migrate off projected columns.
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import { expandSpec } from "./modules";
import { buildResolveCtx } from "./ctx";
import { ENGINE_ADAPTERS, type AnyResourceAdapter } from "./registry";
import { plan, type Plan } from "./plan";
import type { LadanConfigSpec } from "./spec";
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
import { supersedeWithSpec } from "./versions/store";
import { invalidateActiveConfigRegistry } from "./active-registry";
import { sanitizeSpecForActive } from "./secret-sanitize";

export class InvalidPlanError extends Error {
  constructor(readonly errors: string[]) {
    super(
      `config plan has ${errors.length} error(s):\n${errors.map((e) => `  - ${e}`).join("\n")}`,
    );
    this.name = "InvalidPlanError";
  }
}

export type ApplyResult = {
  plan: Plan;
  applied: boolean;
  /** One-time secrets minted during create (e.g. api-key tokens). Show once. */
  newSecrets: NewSecret[];
};

export type ApplyOptions = { dryRun?: boolean; label?: string };

export async function apply(
  authz: AuthzContext,
  rawSpec: unknown,
  opts: ApplyOptions = {},
): Promise<ApplyResult> {
  const spec = expandSpec(rawSpec);
  const p = await plan(authz, spec);
  if (p.errors.length > 0) throw new InvalidPlanError(p.errors);
  if (opts.dryRun) return { plan: p, applied: false, newSecrets: [] };

  const newSecrets = await ensureRuntimeAnchors(authz, spec);
  await supersedeWithSpec(
    sanitizeSpecForActive(spec),
    opts.label ?? "applied inline config",
    authz.actorRef,
  );
  invalidateActiveConfigRegistry();
  return { plan: p, applied: true, newSecrets };
}

export async function ensureRuntimeAnchors(
  authz: AuthzContext,
  spec: LadanConfigSpec,
): Promise<NewSecret[]> {
  const expandedSpec = expandSpec(spec);
  const newSecrets: NewSecret[] = [];
  const sink: SecretSink = { record: (s) => newSecrets.push(s) };

  for (const adapter of ENGINE_ADAPTERS) {
    const ctx = await buildResolveCtx();
    const actualByKey = await indexActualByKey(adapter, authz, ctx);
    for (const entry of (expandedSpec[adapter.type] as unknown[]) ?? []) {
      const key = adapter.specKey(entry);
      const actual = actualByKey.get(key);
      if (actual === undefined) {
        await adapter.create(authz, entry, ctx, sink);
        continue;
      }
      if (!shouldRefreshCompatibilityColumns(adapter.type)) continue;
      const changed = adapter.diff(entry, actual, ctx);
      if (changed.length > 0) await adapter.update(authz, entry, actual, ctx);
    }
  }

  await applyDefaults(authz, expandedSpec);
  return newSecrets;
}

async function indexActualByKey(
  adapter: AnyResourceAdapter,
  authz: AuthzContext,
  ctx: ResolveCtx,
): Promise<Map<string, unknown>> {
  const out = new Map<string, unknown>();
  for (const row of await adapter.list(authz)) out.set(adapter.actualKey(row, ctx), row);
  return out;
}

function shouldRefreshCompatibilityColumns(type: string): boolean {
  // MCP server request-time config now comes from the active registry. Keep the
  // row as a stable anchor for uploads/audit/scopes, but do not project template
  // parameters or freeform tool rows on every promote.
  if (type === "mcpServers") return false;
  // Existing api_key rows hold token hashes and operational last-used state.
  // Registry grants are natural-ref based, so scope join rows are compatibility
  // data only; do not rewrite existing grants during document promotion.
  if (type === "apiKeys") return false;
  return true;
}

/**
 * Reconcile the model "one default per family" singletons in runtime anchor
 * tables so existing model pickers and provider helpers keep working while
 * default reads migrate to the registry.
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

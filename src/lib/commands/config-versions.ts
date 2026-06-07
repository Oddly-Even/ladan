/**
 * Config-version commands — the shared controller for the web actions
 * (`src/app/actions/config.ts`) and the management MCP ops
 * (`src/lib/mcp/tools/management/registry.ts`). The declarative document is the
 * authoring layer: operators edit a draft (which may be plan-invalid), see how
 * it's invalid, and only a valid draft can be promoted to active.
 *
 * `promote` validates the draft, ensures the runtime anchor/secret rows it
 * needs, then flips that document active. Secrets are never persisted: the
 * stored draft carries SecretRef placeholders; a caller may pass a `resolvedSpec`
 * (refs filled with operator-entered values at promote time) that is used for
 * anchor creation but never written back.
 */
import { withAudit } from "@/lib/audit/audited";
import type { AuthzContext } from "@/lib/auth/authz-context";
import {
  exportLiveSpec,
  ensureRuntimeAnchors,
  validateConfig,
  configDrift,
  missingCreateSecrets,
  InvalidPlanError,
  type ApplyResult,
  type ConfigValidation,
  type ConfigDriftResult,
} from "@/lib/config-engine";
import { invalidateActiveConfigRegistry } from "@/lib/config-engine/active-registry";
import { sanitizeSpecForActive } from "@/lib/config-engine/secret-sanitize";
import {
  LadanConfigSpecSchema,
  MANAGED_RESOURCE_TYPES,
  type LadanConfigSpec,
} from "@/lib/config-engine/spec";
import { stableStringify } from "@/lib/config-engine/resource-adapter";
import {
  createDraft,
  discardDraft,
  getActive,
  getVersion,
  listVersions,
  markActive,
  updateDraftSpec,
  type ConfigVersionRow,
} from "@/lib/config-engine/versions/store";
import { actorFields } from "./audit";

export type DraftUpdateResult = { version: ConfigVersionRow; validation: ConfigValidation };

export function listConfigVersionsCommand(authz: AuthzContext): Promise<ConfigVersionRow[]> {
  authz.require("read", "Config");
  return listVersions();
}

export async function getConfigVersionCommand(
  authz: AuthzContext,
  id: string,
): Promise<ConfigVersionRow | null> {
  authz.require("read", "Config");
  return getVersion(id);
}

export function createDraftCommand(
  authz: AuthzContext,
  input: { forkFromActive?: boolean; label?: string } = {},
): Promise<ConfigVersionRow> {
  authz.require("manage", "Config");
  return withAudit(
    {
      action: "admin.config.draft_create",
      ...actorFields(authz),
      targetType: "config_version",
      resolveTargetId: (r) => r.id,
      params: { forkFromActive: input.forkFromActive ?? false, label: input.label },
    },
    () => createDraft({ ...input, createdBy: authz.actorRef }),
  );
}

/**
 * The single shared "working draft" the per-resource inline edit/create flows
 * accumulate into: the most recent draft, or a new one forked from active. (The
 * /config workbench may hold other drafts; this is the one the operator pages
 * stage edits into, surfaced by a "review & promote" banner.)
 */
export async function getOrCreateWorkingDraftCommand(
  authz: AuthzContext,
): Promise<ConfigVersionRow> {
  authz.require("manage", "Config");
  const existing = (await listVersions()).find((v) => v.status === "draft");
  return existing ?? createDraftCommand(authz, { forkFromActive: true, label: "working draft" });
}

/**
 * Stage a config change into the working draft: get-or-create the draft, apply a
 * pure transform to its spec, persist, and return the validation. This is the
 * seam the operator inline create/edit/delete flows route through instead of
 * mutating live — nothing takes effect until the draft is promoted.
 */
export async function stageWorkingDraftCommand(
  authz: AuthzContext,
  transform: (spec: LadanConfigSpec) => LadanConfigSpec,
): Promise<DraftUpdateResult> {
  authz.require("manage", "Config");
  const draft = await getOrCreateWorkingDraftCommand(authz);
  const next = transform(draft.spec as LadanConfigSpec);
  return updateDraftCommand(authz, draft.id, next);
}

/** Read-only peek at the working draft (latest draft), for the "review & promote" banner. */
export async function getWorkingDraftCommand(
  authz: AuthzContext,
): Promise<ConfigVersionRow | null> {
  authz.require("read", "Config");
  return (await listVersions()).find((v) => v.status === "draft") ?? null;
}

/**
 * Persist a draft's spec (raw — a structurally-invalid draft may be saved) and
 * return the full validation so the caller sees exactly what's wrong and where:
 * structural field paths, unresolved references, and secrets to supply at
 * promote. Saving never blocks; promotion does.
 */
export function updateDraftCommand(
  authz: AuthzContext,
  id: string,
  spec: unknown,
): Promise<DraftUpdateResult> {
  authz.require("manage", "Config");
  return withAudit(
    {
      action: "admin.config.draft_update",
      ...actorFields(authz),
      targetType: "config_version",
      resolveTargetId: (r) => r.version.id,
      params: { id },
    },
    async () => {
      const version = await updateDraftSpec(id, spec);
      const validation = await validateConfig(authz, spec);
      return { version, validation };
    },
  );
}

export function validateDraftCommand(authz: AuthzContext, id: string): Promise<ConfigValidation> {
  authz.require("read", "Config");
  return (async () => {
    const row = await getVersion(id);
    if (!row) throw new Error(`config version ${id} not found`);
    return validateConfig(authz, row.spec);
  })();
}

export type PromoteResult = { version: ConfigVersionRow; result: ApplyResult };

/**
 * Promote a draft to active. Applies through the engine (per-resource commands),
 * so a draft only goes active once it is valid. The stored (refs-only) draft
 * spec is what becomes active; `resolvedSpec` (if given) is the secret-filled
 * spec used to create/update secret-store anchors, never persisted.
 */
export function promoteDraftCommand(
  authz: AuthzContext,
  id: string,
  opts: { resolvedSpec?: LadanConfigSpec } = {},
): Promise<PromoteResult> {
  authz.require("manage", "Config");
  return withAudit(
    {
      action: "admin.config.promote",
      ...actorFields(authz),
      targetType: "config_version",
      resolveTargetId: (r) => r.version.id,
      params: { id },
    },
    async () => {
      const row = await getVersion(id);
      if (!row) throw new Error(`config version ${id} not found`);
      if (row.status !== "draft") throw new Error(`config version ${id} is not a draft`);
      const applySpec = opts.resolvedSpec ?? (row.spec as LadanConfigSpec);

      // Gate on the full validation (structural + references + secrets) so an
      // invalid draft never goes active and the failure is a clear, located
      // message — not a raw throw from deep in apply.
      const validation = await validateConfig(authz, applySpec);
      const blocking = validation.issues
        .filter((i) => i.severity === "error")
        .map((i) => (i.path ? `${i.path}: ${i.message}` : i.message));
      if (validation.plan) {
        for (const s of missingCreateSecrets(applySpec, validation.plan)) {
          blocking.push(`${s.path}: ${s.message}`);
        }
      }
      if (blocking.length > 0) throw new InvalidPlanError(blocking);

      const newSecrets = await ensureRuntimeAnchors(authz, applySpec);
      await updateDraftSpec(id, sanitizeSpecForActive(row.spec as LadanConfigSpec));
      const version = await markActive(id);
      invalidateActiveConfigRegistry();
      const result: ApplyResult = {
        plan: validation.plan ?? {
          actions: [],
          summary: { create: 0, update: 0, delete: 0, noop: 0 },
          deletes: [],
          errors: [],
        },
        applied: true,
        newSecrets,
      };
      return { version, result };
    },
  );
}

/**
 * Seed the initial active version from the live deployment (the config "data
 * migration"): export current state to a spec and persist it active. Idempotent
 * — a no-op once an active version exists. Run after schema migration on a
 * deployment that predates the config document.
 */
export function initActiveConfigCommand(authz: AuthzContext): Promise<ConfigVersionRow> {
  authz.require("manage", "Config");
  return withAudit(
    {
      action: "admin.config.promote",
      ...actorFields(authz),
      targetType: "config_version",
      resolveTargetId: (r) => r.id,
      params: { seed: true },
    },
    async () => {
      const existing = await getActive();
      if (existing) return existing;
      const spec = await exportLiveSpec(authz);
      const draft = await createDraft({
        label: "seeded from live state",
        createdBy: authz.actorRef,
      });
      await updateDraftSpec(draft.id, spec);
      return markActive(draft.id);
    },
  );
}

/**
 * Drift check: does the live deployment still match the active document? Makes
 * the "tables are a derived projection" invariant observable — the one expected
 * source of drift is the model-migration cutover (see docs/declarative-config.md).
 */
export async function configDriftCommand(authz: AuthzContext): Promise<ConfigDriftResult> {
  authz.require("read", "Config");
  return configDrift(authz);
}

export function discardDraftCommand(authz: AuthzContext, id: string): Promise<{ found: boolean }> {
  authz.require("manage", "Config");
  return withAudit(
    {
      action: "admin.config.discard",
      ...actorFields(authz),
      targetType: "config_version",
      targetId: id,
      params: { id },
    },
    () => discardDraft(id),
  );
}

export type ResourceDiff = { type: string; added: number; removed: number; changed: number };

/** Per-resource-type counts of how config `b` differs from config `a`. */
export async function diffConfigVersionsCommand(
  authz: AuthzContext,
  aId: string,
  bId: string,
): Promise<ResourceDiff[]> {
  authz.require("read", "Config");
  const [a, b] = await Promise.all([getVersion(aId), getVersion(bId)]);
  if (!a) throw new Error(`config version ${aId} not found`);
  if (!b) throw new Error(`config version ${bId} not found`);
  const specA = LadanConfigSpecSchema.parse(a.spec);
  const specB = LadanConfigSpecSchema.parse(b.spec);
  return MANAGED_RESOURCE_TYPES.map((type) => {
    const left = (specA[type] ?? []) as Array<Record<string, unknown>>;
    const right = (specB[type] ?? []) as Array<Record<string, unknown>>;
    return { type, ...countDiff(left, right) };
  }).filter((d) => d.added + d.removed + d.changed > 0);
}

/**
 * Set diff by stable JSON identity. An entry present in both with a different
 * shape can't be matched by value alone, so this counts presence: entries only
 * in `right` are added, only in `left` are removed, and the remainder unchanged.
 * Renames/edits surface as one add + one remove — coarse but honest at this layer
 * (the full plan diff is what drives promotion).
 */
function countDiff(
  left: Array<Record<string, unknown>>,
  right: Array<Record<string, unknown>>,
): { added: number; removed: number; changed: number } {
  const leftKeys = new Set(left.map(stableStringify));
  const rightKeys = new Set(right.map(stableStringify));
  let added = 0;
  let removed = 0;
  for (const k of rightKeys) if (!leftKeys.has(k)) added++;
  for (const k of leftKeys) if (!rightKeys.has(k)) removed++;
  return { added, removed, changed: 0 };
}

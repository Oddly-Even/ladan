/**
 * The resource adapter — one per managed resource type — is the single seam
 * that drives import (export), plan, and apply off one definition. plan() and
 * apply() are generic over adapters; the per-resource knowledge (natural key,
 * how to read live rows, how to diff, how to map a spec entry to the existing
 * command inputs) lives here.
 *
 * Adapters call the existing `src/lib/commands/**` functions for every write, so
 * RBAC (`authz.require`) and `withAudit` are preserved. They never touch the DB
 * directly for writes.
 *
 * Source: src/lib/config-engine/{plan,apply,export}.ts (consumers);
 * src/lib/config-engine/adapters/** (implementations); ctx.ts (ResolveCtx impl).
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import type { ManagedResourceType, ProviderRef, ModelRef } from "./spec";
import { resolveSecretRef, type SecretRef } from "./secret-ref";

/**
 * Natural-key → uuid resolution (and the reverse, for export), built once per
 * apply phase from live DB snapshots and rebuilt between phases as creates add
 * rows. The `*ByRef` lookups throw a clear error when the referenced resource is
 * absent (becomes a plan/apply error); the `*ById` reverse lookups return
 * undefined (export tolerates dangling refs).
 */
export interface ResolveCtx {
  providerIdByRef(ref: ProviderRef): string;
  providerRefById(id: string): ProviderRef | undefined;
  embeddingModelIdByRef(ref: ModelRef): string;
  embeddingModelRefById(id: string): ModelRef | undefined;
  completionModelIdByRef(ref: ModelRef): string;
  completionModelRefById(id: string): ModelRef | undefined;
  collectionIdBySlug(slug: string): string;
  collectionSlugById(id: string): string | undefined;
  mcpServerIdBySlug(slug: string): string;
  mcpServerSlugById(id: string): string | undefined;
  resolveSecret(ref: SecretRef): string;
}

export type ResourceActionKind = "create" | "update" | "delete" | "no-op";

/** A secret minted during a create (e.g. an api-key token) that must be shown once. */
export type NewSecret = { resource: string; key: string; secret: string; note?: string };

/** Where adapters report one-time secrets minted on create. apply() collects them. */
export interface SecretSink {
  record(secret: NewSecret): void;
}

/**
 * `TSpec` is the declarative entry from `LadanConfigSpec`; `TActual` is the live
 * public row the resource's `list` returns.
 */
export interface ResourceAdapter<TSpec, TActual> {
  /** Spec array key + managed-scope key. */
  type: ManagedResourceType;
  /** Singular human label for the plan preview (e.g. "collection"). */
  label: string;

  specKey(s: TSpec): string;
  /**
   * Natural key of a live row, for pairing against `specKey`. Takes `ctx`
   * because some rows (models) carry only a uuid FK and must resolve it to the
   * referenced resource's natural key; row-local keys (slug/url/name) ignore it.
   */
  actualKey(a: TActual, ctx: ResolveCtx): string;

  /** Live rows, via the resource's list command (read-only, RBAC-gated). */
  list(authz: AuthzContext): Promise<TActual[]>;

  /**
   * Live row → spec entry, for export. Emits secret refs/previews, never values.
   * May be async (e.g. the mcp-servers adapter loads a freeform server's tools).
   */
  fromDb(a: TActual, ctx: ResolveCtx): TSpec | Promise<TSpec>;

  /**
   * Declarative fields that differ (empty ⇒ no-op). Compares only updatable
   * fields; throws when an immutable field changed (surfaced as a plan error).
   * Secrets are compared by presence/identity, never by value.
   */
  diff(s: TSpec, a: TActual, ctx: ResolveCtx): string[];

  /**
   * Natural-key references this spec entry makes to OTHER managed resources, for
   * plan-time existence checks against live rows ∪ spec entries (so a reference
   * to a resource created in the same spec resolves). Secret/env refs are NOT
   * included — those resolve at apply time. Omit when the resource has no refs.
   */
  refs?(s: TSpec): Array<{ type: ManagedResourceType; key: string }>;

  /**
   * Secrets this spec entry needs supplied to be CREATED (resolved at promote
   * time). `present` is whether the entry currently carries the ref. Validation
   * reports an absent one as a warning on a draft (supply it at promote) and a
   * blocking error at promote if a create still lacks it. Omit when the resource
   * needs no secret. `field` is the dotted path within the entry (e.g. "apiKeyRef").
   */
  requiredSecrets?(s: TSpec): Array<{ field: string; label: string; present: boolean }>;

  /** `secrets` receives any one-time secret minted on create (api-key token). */
  create(authz: AuthzContext, s: TSpec, ctx: ResolveCtx, secrets: SecretSink): Promise<TActual>;
  update(authz: AuthzContext, s: TSpec, a: TActual, ctx: ResolveCtx): Promise<TActual>;
  delete(authz: AuthzContext, a: TActual): Promise<void>;

  /** Upstream-provisioned rows; protected from prune/update by managed scope. */
  isExternallyManaged(a: TActual): boolean;
}

/** Re-export so adapters resolve secrets through one import. */
export { resolveSecretRef };

/** Deterministic deep equality via stable-key JSON — for normalized comparisons. */
export function stableEqual(a: unknown, b: unknown): boolean {
  return stableStringify(a) === stableStringify(b);
}

export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`);
  return `{${entries.join(",")}}`;
}

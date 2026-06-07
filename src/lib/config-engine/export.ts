/**
 * exportSpec() returns the active config document directly. The active
 * `config_version.spec` is the runtime source of truth; export no longer
 * reconstructs config from relational projection tables.
 *
 * exportLiveSpec() is kept for the one-time migration/seed path from older
 * deployments that do not yet have an active config document.
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import { LadanConfigSpecSchema, type LadanConfigSpec } from "./spec";
import { buildResolveCtx } from "./ctx";
import { ENGINE_ADAPTERS } from "./registry";
import { EMPTY_SPEC, getActive } from "./versions/store";

export async function exportSpec(authz: AuthzContext): Promise<LadanConfigSpec> {
  authz.require("read", "Config");
  const active = await getActive();
  if (!active) return EMPTY_SPEC;
  return LadanConfigSpecSchema.parse(active.spec);
}

export async function exportLiveSpec(authz: AuthzContext): Promise<LadanConfigSpec> {
  authz.require("read", "Config");
  const ctx = await buildResolveCtx();
  const draft: Record<string, unknown> = {
    version: 1,
    modules: [],
  };

  for (const adapter of ENGINE_ADAPTERS) {
    const entries: unknown[] = [];
    for (const row of await adapter.list(authz)) {
      try {
        entries.push(await adapter.fromDb(row, ctx));
      } catch {
        // A dangling live row that cannot be represented is omitted from the
        // seed document. Health checks will surface missing anchors afterward.
      }
    }
    draft[adapter.type] = entries;
  }

  return LadanConfigSpecSchema.parse(draft);
}

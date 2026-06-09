/**
 * exportSpec() — produce a `LadanConfigSpec` from the live DB via the same
 * adapters apply/plan use (each adapter's `fromDb`). Export is FLAT: it emits
 * concrete resources, never `modules[]` (re-collapsing rows into module calls is
 * ambiguous). Secrets are emitted as placeholder refs / previews, never values,
 * so an exported spec is safe to commit and re-apply: `export → plan` is all
 * no-op (the existing rows match; placeholder secret refs are never resolved
 * because no create runs).
 *
 * A collection's universal endpoint is auto-provisioned infra (one per embedding
 * model), not a spec resource, so export never emits it — it reappears on the
 * next apply when the collection is created.
 *
 * Source: src/lib/config-engine/{plan,apply}.ts (the import side).
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import { LadanConfigSpecSchema, type LadanConfigSpec } from "./spec";
import { buildResolveCtx } from "./ctx";
import { ENGINE_ADAPTERS } from "./registry";

export async function exportSpec(authz: AuthzContext): Promise<LadanConfigSpec> {
  const ctx = await buildResolveCtx();
  const draft: Record<string, unknown> = {
    version: 1,
    managed: { prune: [], protectExternallyManaged: true },
    modules: [],
  };

  for (const adapter of ENGINE_ADAPTERS) {
    const entries: unknown[] = [];
    for (const a of await adapter.list(authz)) {
      try {
        entries.push(await adapter.fromDb(a, ctx));
      } catch {
        // A row fromDb can't represent (e.g. a model whose provider FK is
        // dangling) is dropped from the export rather than failing the whole run.
      }
    }
    draft[adapter.type] = entries;
  }

  // Validate + normalize through the same schema the import side parses.
  return LadanConfigSpecSchema.parse(draft);
}

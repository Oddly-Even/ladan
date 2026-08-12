/**
 * Pre-upgrade preflight: what this release will NOT carry across from the
 * configured-endpoint generation.
 *
 * Migration `0166` drops `mcp_server`, and the derived runtime surface has no
 * per-endpoint template parameters. Model pins, rerank bindings, the operator
 * authority floor, groundedness sampling and DCAT config all lived there. The
 * migration refuses while any endpoint row remains, so nothing is destroyed
 * silently — but adopting the deliveries does not carry the CONFIGURATION over
 * either, and that loss is invisible unless someone looks.
 *
 * This script looks. Run it against the OLD database, on the previous release,
 * BEFORE upgrading:
 *
 *   docker exec ladan-dev bash -lc "cd /workspace && bun run scripts/preflight-endpoint-policy.ts"
 *
 * It reads `mcp_server` with raw SQL (the Drizzle table is gone in this
 * release, deliberately), prints every parameter that will be lost mapped to
 * the service-policy field that replaces it, and exits non-zero when anything
 * is found — so a deploy pipeline can gate on it.
 *
 * Everything it reports is re-declarable after the upgrade with
 * `set_service_runtime_policy` (or the service page's Models and retrieval
 * policy section). Per-tool differences have no single-service equivalent in
 * v1: those endpoints become separate services.
 *
 * Source: docs/runtime-endpoint.md ("Upgrading past the endpoint generation").
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";

/**
 * Old template parameter → the service-policy field that replaces it. A `null`
 * disposition means the parameter has no replacement in this release and its
 * behaviour is simply gone; the operator needs to know which of those they were
 * relying on.
 */
const DISPOSITIONS: Record<string, string | null> = {
  // Retrieval policy — all restored as service-level fields.
  rerank_model_id: "runtime policy: rerank (pinned)",
  deep_retrieve_rerank_model_id: "runtime policy: rerank (service-level, not per-tool)",
  overview_rerank_model_id: "runtime policy: rerank (service-level, not per-tool)",
  authority_floor: "runtime policy: authorityFloor",
  no_mix: "runtime policy: noMix",
  result_ui: "runtime policy: resultUi",
  groundedness_sample_percent: "runtime policy: groundednessSamplePercent",
  // Model pins — one service-level axis each.
  judge_model_id: "runtime policy: completion (service-level, not per-tool)",
  overview_model_id: "runtime policy: completion (service-level, not per-tool)",
  research_model_id: "runtime policy: completion (service-level, not per-tool)",
  file_completion_model_id: "runtime policy: completion (service-level, not per-tool)",
  completion_model_id: "runtime policy: completion",
  overview_groundedness_model_id: "runtime policy: groundedness (service-level, not per-tool)",
  research_groundedness_model_id: "runtime policy: groundedness (service-level, not per-tool)",
  file_groundedness_model_id: "runtime policy: groundedness (service-level, not per-tool)",
  groundedness_model_id: "runtime policy: groundedness",
  transcription_model_id: "runtime policy: transcription",
  // Derived in this release — the capability bundles and the corpus decide.
  embedding_model_id: "derived (the collection's own embedding model)",
  file_embedding_model_id: "derived (the deployment's default embedding model)",
  // Retired with no replacement.
  file_ttl_hours: null,
  max_files_per_session: null,
  skip_session_check: null,
  names: null,
};

/** `enable_*` toggles are all derived from capability bundles + corpus presence. */
function dispositionFor(key: string): string | null | undefined {
  if (key.startsWith("enable_")) return "derived (capability bundles + corpus presence)";
  return DISPOSITIONS[key];
}

type EndpointRow = {
  id: string;
  slug: string;
  name: string;
  template_id: string;
  parameters: Record<string, unknown> | null;
  dcat: unknown;
};

async function main(): Promise<void> {
  const exists = await db.execute(
    sql`SELECT to_regclass('public.mcp_server') IS NOT NULL AS present`,
  );
  if (!(exists as unknown as { present: boolean }[])[0]?.present) {
    console.log(
      "No `mcp_server` table — this database is already past the endpoint generation. Nothing to preflight.",
    );
    return;
  }

  const rows = (await db.execute(
    sql`SELECT id, slug, name, template_id, parameters, dcat FROM mcp_server ORDER BY slug`,
  )) as unknown as EndpointRow[];

  if (rows.length === 0) {
    console.log(
      "No configured endpoints remain. The upgrade will carry nothing across, and needs to.",
    );
    return;
  }

  let lost = 0;
  console.log(`${rows.length} configured endpoint(s) present.\n`);

  for (const row of rows) {
    const params = row.parameters ?? {};
    const entries = Object.entries(params).filter(([, value]) => {
      // An unset parameter carried no behaviour, so it cannot be lost.
      if (value === null || value === undefined) return false;
      if (value === false) return false;
      if (Array.isArray(value) && value.length === 0) return false;
      return true;
    });
    const carried: string[] = [];
    const retired: string[] = [];
    for (const [key, value] of entries) {
      const disposition = dispositionFor(key);
      if (disposition === undefined) {
        retired.push(`  ${key} = ${JSON.stringify(value)}  →  UNKNOWN parameter, inspect by hand`);
        continue;
      }
      if (disposition === null) {
        retired.push(
          `  ${key} = ${JSON.stringify(value)}  →  RETIRED, no replacement in this release`,
        );
        continue;
      }
      if (disposition.startsWith("derived")) continue;
      carried.push(`  ${key} = ${JSON.stringify(value)}  →  ${disposition}`);
    }
    if (row.dcat) {
      carried.push(`  dcat = <config>  →  service.dcat (re-declare with set_service_dcat)`);
    }
    if (carried.length === 0 && retired.length === 0) continue;
    lost += carried.length + retired.length;
    console.log(`${row.slug} (${row.name}, template ${row.template_id})`);
    for (const line of [...carried, ...retired]) console.log(line);
    console.log("");
  }

  if (lost === 0) {
    console.log("No endpoint carries configuration this release cannot express. Safe to upgrade.");
    return;
  }

  console.log(
    `${lost} setting(s) will NOT survive the upgrade.\n` +
      "Adopting a delivery preserves its ACCESS (the grant, its ceiling, its slice) but not its\n" +
      "configuration. Re-declare the settings above after upgrading, per service, with\n" +
      "`set_service_runtime_policy` or the service page's Models and retrieval policy section.\n" +
      "Endpoints whose settings differ PER TOOL have no single-service equivalent in v1 — split\n" +
      "those into separate services.",
  );
  process.exitCode = 1;
}

await main();
process.exit(process.exitCode ?? 0);

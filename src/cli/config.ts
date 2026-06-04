#!/usr/bin/env bun
/**
 * Declarative config CLI — `plan` / `apply` / `export` over a checked-in spec
 * file, the GitOps surface for the config engine. Runs the same engine the
 * management MCP ops and web actions use, under a headless system-admin actor.
 *
 *   bun run config:plan   config/specs/example.json
 *   bun run config:apply  config/specs/example.json --prune
 *   bun run config:export > current.json
 *
 * Specs are JSON. Secrets are never in the spec — they are `SecretRef`s the
 * engine resolves from the environment at apply time.
 */
import { Command } from "commander";
import { readFileSync } from "node:fs";
import { makeAuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import {
  apply,
  exportSpec,
  plan,
  renderPlan,
  InvalidPlanError,
  PruneNotConfirmedError,
} from "@/lib/config-engine";

// Headless runs act as a system admin; every write still flows through the
// command layer's audit (actor recorded as operator with no ref).
const systemAuthz = makeAuthzContext({
  actorKind: "operator",
  actorRef: null,
  ability: abilityForRole("admin"),
});

function loadSpec(file: string): unknown {
  return JSON.parse(readFileSync(file, "utf8"));
}

const program = new Command();
program.name("ladan-config").description("Declarative config (plan/apply/export)").version("0.0.0");

program
  .command("plan")
  .argument("<file>", "spec JSON file")
  .description("Show the delta between the spec and the live deployment")
  .action(async (file: string) => {
    const result = await plan(systemAuthz, loadSpec(file));
    console.log(renderPlan(result));
    process.exit(result.errors.length > 0 ? 1 : 0);
  });

program
  .command("apply")
  .argument("<file>", "spec JSON file")
  .option("--dry-run", "print the plan without applying")
  .option("--prune", "allow destroying managed resources absent from the spec")
  .description("Converge the deployment to the spec")
  .action(async (file: string, opts: { dryRun?: boolean; prune?: boolean }) => {
    try {
      const result = await apply(systemAuthz, loadSpec(file), {
        dryRun: opts.dryRun,
        allowPrune: opts.prune,
      });
      console.log(renderPlan(result.plan));
      if (!result.applied) {
        console.log("\n(dry run — nothing applied)");
        return;
      }
      console.log("\nApplied.");
      for (const s of result.newSecrets) {
        console.log(
          `  secret ${s.resource} "${s.key}": ${s.secret}${s.note ? `  (${s.note})` : ""}`,
        );
      }
    } catch (e) {
      if (e instanceof PruneNotConfirmedError) {
        console.error(
          `Refusing to destroy ${e.deletes.length} resource(s). Re-run with --prune to confirm.`,
        );
        process.exit(2);
      }
      if (e instanceof InvalidPlanError) {
        console.error(e.message);
        process.exit(1);
      }
      throw e;
    }
  });

program
  .command("export")
  .description("Export the live deployment as a spec (JSON, secrets as placeholder refs)")
  .action(async () => {
    console.log(JSON.stringify(await exportSpec(systemAuthz), null, 2));
  });

await program.parseAsync(process.argv);

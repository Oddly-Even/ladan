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
import { closeDb } from "@/lib/db/client";
import { makeAuthzContext } from "@/lib/auth/authz-context";
import { abilityForRole } from "@/lib/auth/rbac";
import {
  apply,
  exportSpec,
  plan,
  renderPlan,
  InvalidPlanError,
  PruneNotConfirmedError,
  type ConfigValidation,
} from "@/lib/config-engine";
import {
  configDriftCommand,
  createDraftCommand,
  initActiveConfigCommand,
  listConfigVersionsCommand,
  promoteDraftCommand,
  updateDraftCommand,
  validateDraftCommand,
} from "@/lib/commands/config-versions";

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

function printValidation(v: ConfigValidation): void {
  for (const i of v.issues) {
    const tag = i.severity === "error" ? "!" : "~";
    console.log(`${tag} ${i.path ? `${i.path}: ` : ""}${i.message}`);
  }
  if (v.plan) console.log(renderPlan(v.plan));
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

program
  .command("versions")
  .description("List stored config versions (active, superseded, drafts)")
  .action(async () => {
    const rows = await listConfigVersionsCommand(systemAuthz);
    for (const r of rows) {
      console.log(`#${r.seq}\t${r.status}\t${r.id}\t${r.label || "(no label)"}`);
    }
  });

program
  .command("init")
  .description("Seed the initial active version from the live deployment (idempotent)")
  .action(async () => {
    const row = await initActiveConfigCommand(systemAuthz);
    console.log(`Active config version #${row.seq}: ${row.id}`);
  });

program
  .command("drift")
  .description("Check whether the live deployment still matches the active config document")
  .action(async () => {
    const d = await configDriftCommand(systemAuthz);
    if (!d.hasActive) {
      console.log("No active config version — nothing to compare against.");
      return;
    }
    if (!d.drifted) {
      console.log("In sync: live matches the active config document.");
      return;
    }
    console.log("DRIFT: live diverges from the active config document.\n");
    if (d.plan) console.log(renderPlan(d.plan));
    process.exit(1);
  });

program
  .command("draft")
  .argument("<file>", "spec JSON file")
  .option("--fork", "seed lineage from the current active version")
  .option("--label <label>", "operator note")
  .description("Create a draft version from a spec file (prints the draft id)")
  .action(async (file: string, opts: { fork?: boolean; label?: string }) => {
    const draft = await createDraftCommand(systemAuthz, {
      forkFromActive: opts.fork,
      label: opts.label,
    });
    const { validation } = await updateDraftCommand(systemAuthz, draft.id, loadSpec(file));
    printValidation(validation);
    console.log(`\nDraft #${draft.seq} created: ${draft.id}`);
    process.exit(validation.ok ? 0 : 1);
  });

program
  .command("validate")
  .argument("<id>", "draft version id")
  .description("Show validation issues + the plan for a draft against the live deployment")
  .action(async (id: string) => {
    const validation = await validateDraftCommand(systemAuthz, id);
    printValidation(validation);
    process.exit(validation.ok ? 0 : 1);
  });

program
  .command("promote")
  .argument("<id>", "draft version id")
  .option("--prune", "allow destroying managed resources absent from the spec")
  .description("Promote a draft to active (applies it, then marks it active)")
  .action(async (id: string, opts: { prune?: boolean }) => {
    try {
      const { result } = await promoteDraftCommand(systemAuthz, id, { prune: opts.prune });
      console.log(renderPlan(result.plan));
      console.log("\nPromoted to active.");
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

await program.parseAsync(process.argv);
// Commands that return normally (init/export/versions/drift) leave the DB pool
// open; drain it so the process exits instead of idling out `idle_timeout`.
await closeDb();

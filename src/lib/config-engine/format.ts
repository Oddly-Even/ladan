/**
 * Human-readable rendering of a Plan, terraform-style. Used by the CLI dry-run,
 * the management `plan_config` tool, and the destructive-confirm summary for
 * `apply_config`. The structured `Plan` is the machine surface; this is the text.
 */
import type { Plan, PlanAction } from "./plan";

const SIGIL: Record<PlanAction["action"], string> = {
  create: "+",
  update: "~",
  delete: "-",
  "no-op": " ",
};

function renderAction(a: PlanAction): string {
  const sigil = SIGIL[a.action];
  const head = `${sigil} ${a.label} "${a.key}"`;
  if (a.action === "update" && a.changedFields?.length) {
    return `${head}  (update: ${a.changedFields.join(", ")})`;
  }
  if (a.action === "delete") return `${head}  (destroy)${a.prune ? " [prune]" : ""}`;
  return head;
}

export function renderPlan(plan: Plan): string {
  const lines: string[] = [];
  const { create, update, delete: del, noop } = plan.summary;
  lines.push(
    `Plan: ${create} to create, ${update} to change, ${del} to destroy, ${noop} unchanged`,
  );

  // Show changes (skip no-ops) in adapter order; deletes are visible inline via sigil.
  const changes = plan.actions.filter((a) => a.action !== "no-op");
  if (changes.length > 0) {
    lines.push("");
    for (const a of changes) lines.push(renderAction(a));
  }

  if (plan.errors.length > 0) {
    lines.push("", "Errors (plan is not applyable until resolved):");
    for (const e of plan.errors) lines.push(`  ! ${e}`);
  }
  return lines.join("\n");
}

/** One-line destroy summary for the apply_config elicitation confirm. */
export function renderPruneSummary(plan: Plan): string {
  if (plan.deletes.length === 0) return "No resources will be destroyed.";
  const items = plan.deletes.map((d) => `${d.label} "${d.key}"`).join(", ");
  return `Will DESTROY ${plan.deletes.length} resource(s): ${items}`;
}

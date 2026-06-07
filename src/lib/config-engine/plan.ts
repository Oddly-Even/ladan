/**
 * plan(spec) — compare a candidate config document to the active config
 * document. No live config tables are read for diffing: the active
 * `config_version.spec` is the runtime source of truth, and absence from the
 * candidate is a delete/disable in the document model.
 */
import type { AuthzContext } from "@/lib/auth/authz-context";
import { expandSpec } from "./modules";
import { EMPTY_SPEC, getActive } from "./versions/store";
import { sanitizeSpecForActive } from "./secret-sanitize";
import type { ManagedResourceType } from "./spec";
import {
  compareSpecDocuments,
  validateSpecSemantics,
  type SpecAction,
  type SpecActionKind,
} from "./spec-utils";

export type PlanActionKind = SpecActionKind;

export type PlanAction = SpecAction & {
  type: ManagedResourceType;
};

export type Plan = {
  actions: PlanAction[];
  summary: { create: number; update: number; delete: number; noop: number };
  deletes: PlanAction[];
  errors: string[];
};

export async function plan(_authz: AuthzContext, rawSpec: unknown): Promise<Plan> {
  const spec = expandSpec(rawSpec);
  const activeRow = await getActive();
  const activeSpec = activeRow ? expandSpec(activeRow.spec) : EMPTY_SPEC;

  const actions = compareSpecDocuments(
    sanitizeSpecForActive(spec),
    sanitizeSpecForActive(activeSpec),
  ) as PlanAction[];
  const errors = validateSpecSemantics(spec).map((issue) => issue.message);
  const summary = {
    create: actions.filter((a) => a.action === "create").length,
    update: actions.filter((a) => a.action === "update").length,
    delete: actions.filter((a) => a.action === "delete").length,
    noop: actions.filter((a) => a.action === "no-op").length,
  };

  return {
    actions,
    summary,
    deletes: actions.filter((a) => a.action === "delete"),
    errors,
  };
}

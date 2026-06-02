import type { McpTemplateParameter } from "@/lib/mcp/templates";

/** A single `[key, decl]` template-parameter entry. */
export type ParamEntry = [string, McpTemplateParameter];

/**
 * A top-level parameter plus any parameters that declare `dependsOn` pointing
 * at it. Dependents render nested under their controlling toggle and are
 * revealed only when it is on.
 */
export type ParamGroup = {
  key: string;
  decl: McpTemplateParameter;
  dependents: ParamEntry[];
};

/**
 * Fold a flat parameter list into top-level groups, attaching each dependent
 * (a param whose `dependsOn` names a boolean param in the same list) under its
 * controller. Declaration order is preserved for both top-level entries and
 * each controller's dependents. A `dependsOn` that doesn't resolve to a boolean
 * param in the list falls back to rendering top-level, so a typo can never hide
 * a field.
 */
export function groupParameterEntries(entries: ParamEntry[]): ParamGroup[] {
  const controllers = new Set(
    entries.filter(([, decl]) => decl.type === "boolean").map(([key]) => key),
  );
  const isDependent = ([, decl]: ParamEntry): boolean =>
    !!decl.dependsOn && controllers.has(decl.dependsOn);

  const dependentsByController = new Map<string, ParamEntry[]>();
  for (const entry of entries) {
    if (!isDependent(entry)) continue;
    const controller = entry[1].dependsOn!;
    const list = dependentsByController.get(controller) ?? [];
    list.push(entry);
    dependentsByController.set(controller, list);
  }

  const groups: ParamGroup[] = [];
  for (const [key, decl] of entries) {
    if (isDependent([key, decl])) continue;
    groups.push({ key, decl, dependents: dependentsByController.get(key) ?? [] });
  }
  return groups;
}

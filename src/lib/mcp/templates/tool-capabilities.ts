/**
 * Derive the *full* toggleable-tool catalog of a template — active AND inactive
 * — so the operator UI can render one card per tool with an on/off switch,
 * including tools that aren't currently exposed.
 *
 * `materialize(params)` is the single source of truth for which tools a set of
 * parameter values produces, but it only ever emits *active* tools and `throw`s
 * when an enabled tool lacks a required model. So we can't read the catalog off
 * a single call. Instead we treat `materialize` as a black box and probe it:
 *
 *  - a `baseline` call with every boolean off (and every model/text param set to
 *    a non-empty placeholder, so nothing throws) yields the always-on *core*
 *    tools (e.g. `search_knowledge`);
 *  - flipping one boolean flag on and diffing the result against the baseline
 *    by wire name reveals exactly the tool(s) that flag exposes.
 *
 * A boolean whose flip adds no tool is a *core modifier*, not a tool gate (e.g.
 * `result_ui`, which only changes `search_knowledge`'s wire shape) — it folds
 * into `coreSettings`. This keeps `materialize` authoritative: adding a new tool
 * kind needs no change here.
 *
 * Caveat: the per-flag probe assumes each flag gates its tool(s) independently
 * of the others — true for the `knowledge` template. A template whose flags
 * interact would need a richer probe.
 */
import type { McpTemplate, McpTemplateParameter, TemplateToolDef } from "./types";
import { toolNameForTemplateTool } from "./description-policy";

/** A single `[key, decl]` template-parameter entry. */
export type ParamEntry = [string, McpTemplateParameter];

/** A boolean flag that exposes one or more tools, with its dependent settings. */
export type ToggleToolCapability = {
  /** The gating boolean parameter key, e.g. "enable_overview". */
  flagKey: string;
  flagDecl: Extract<McpTemplateParameter, { type: "boolean" }>;
  /** Tools this flag adds over the baseline (1, or several for a bundle). */
  toolDefs: TemplateToolDef[];
  /**
   * Settings declared `dependsOn` this flag, in declaration order. RAW — the UI
   * layer applies `visibleParameterEntries` (to hide collection-derived models)
   * before rendering, so this stays free of UI concerns.
   */
  dependents: ParamEntry[];
  /** Whether the flag is currently on in the supplied parameter values. */
  enabled: boolean;
  /**
   * Whether enabling requires inline config before save. True when the flag has
   * any dependent setting (a model that `materialize` would throw without).
   * The UI flips no-dependent tools instantly and expands the rest inline.
   */
  requiresConfig: boolean;
  /**
   * Dependent keys that `materialize` THROWS without when the flag is on —
   * i.e. genuinely required to enable (vs. optional rerankers). Derived by
   * probing `materialize` with each model dependent blanked, so it tracks the
   * template's real rules rather than a UI heuristic. The UI disables Save
   * until every *visible* key here has a value. (A derived/hidden key such as
   * `file_embedding_model_id` may appear here; the save action fills it from
   * collections, so the UI ignores hidden ones.)
   */
  requiredToEnableKeys: string[];
};

export type TemplateToolCapabilities = {
  /** `collection_list` params — the server's data source, not a tool. */
  dataSourceParams: ParamEntry[];
  /** Always-on tools (the baseline), e.g. `search_knowledge`. */
  coreToolDefs: TemplateToolDef[];
  /**
   * Settings tied to the core tool(s) — top-level params that neither gate a
   * tool nor depend on a flag (e.g. `result_ui`, `rerank_model_id`). The UI
   * renders these under the first core card.
   */
  coreSettings: ParamEntry[];
  /** One entry per tool-gating boolean flag, in declaration order. */
  toggles: ToggleToolCapability[];
};

/**
 * A non-empty, type-appropriate placeholder so `materialize` never throws on a
 * "required when enabled" model while we probe. The values are never persisted
 * — only fed to the pure `materialize` to read its tool shape.
 */
function placeholderValueFor(decl: McpTemplateParameter): unknown {
  switch (decl.type) {
    case "collection_list":
      return ["__placeholder__"];
    case "number":
      return 0;
    case "boolean":
      return false;
    default:
      // collection_single, secret, string, municipality, and every *_model_single
      // are read by materialize only as non-empty strings.
      return "__placeholder__";
  }
}

function toolNames(defs: TemplateToolDef[]): Set<string> {
  return new Set(defs.map((d) => toolNameForTemplateTool(d)));
}

export function deriveTemplateToolCapabilities(
  template: McpTemplate,
  parameterValues: Record<string, unknown>,
): TemplateToolCapabilities {
  const entries = Object.entries(template.parameters) as ParamEntry[];

  // Base probe params: every param at a safe non-empty placeholder, every
  // boolean off. Flipping one boolean at a time isolates the tools it gates.
  const baseParams: Record<string, unknown> = {};
  for (const [key, decl] of entries) baseParams[key] = placeholderValueFor(decl);

  const baselineDefs = template.materialize(baseParams);
  const baselineNames = toolNames(baselineDefs);

  const dataSourceParams: ParamEntry[] = entries.filter(([, d]) => d.type === "collection_list");

  // Dependents by controller flag, in declaration order.
  const dependentsByFlag = new Map<string, ParamEntry[]>();
  for (const entry of entries) {
    const dep = entry[1].dependsOn;
    if (!dep) continue;
    const list = dependentsByFlag.get(dep) ?? [];
    list.push(entry);
    dependentsByFlag.set(dep, list);
  }

  const toggles: ToggleToolCapability[] = [];
  // Booleans that turned out to add no tool (core modifiers, e.g. result_ui).
  const coreModifierFlags = new Set<string>();

  for (const [key, decl] of entries) {
    if (decl.type !== "boolean") continue;
    const probe = template.materialize({ ...baseParams, [key]: true });
    const added = probe.filter((d) => !baselineNames.has(toolNameForTemplateTool(d)));
    if (added.length === 0) {
      coreModifierFlags.add(key);
      continue;
    }
    const dependents = dependentsByFlag.get(key) ?? [];
    // Probe which dependents materialize won't tolerate empty: blank one model
    // dependent at a time (others stay at placeholder) and see if it throws.
    const requiredToEnableKeys: string[] = [];
    for (const [depKey, depDecl] of dependents) {
      if (!depDecl.type.endsWith("_model_single")) continue;
      try {
        template.materialize({ ...baseParams, [key]: true, [depKey]: "" });
      } catch {
        requiredToEnableKeys.push(depKey);
      }
    }
    toggles.push({
      flagKey: key,
      flagDecl: decl,
      toolDefs: added,
      dependents,
      enabled: parameterValues[key] === true,
      requiresConfig: dependents.length > 0,
      requiredToEnableKeys,
    });
  }

  // Core settings: top-level params that are neither the data source, nor a
  // tool-gating flag, nor a dependent of one. Captures core-modifier booleans
  // (result_ui) and stray top-level models (rerank_model_id).
  const toggleFlagKeys = new Set(toggles.map((t) => t.flagKey));
  const dependentKeys = new Set(
    entries.filter(([, d]) => d.dependsOn && toggleFlagKeys.has(d.dependsOn)).map(([k]) => k),
  );
  const coreSettings: ParamEntry[] = entries.filter(([key, decl]) => {
    if (decl.type === "collection_list") return false;
    if (toggleFlagKeys.has(key)) return false;
    if (dependentKeys.has(key)) return false;
    return coreModifierFlags.has(key) || decl.type !== "boolean";
  });

  return {
    dataSourceParams,
    coreToolDefs: baselineDefs,
    coreSettings,
    toggles,
  };
}

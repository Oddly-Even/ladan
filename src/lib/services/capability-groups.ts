/**
 * The operator-facing behavior vocabulary: the service page and the builder
 * talk about what a service DOES, while the model stores the full
 * `capabilityScope` list. This is the single mapping both the Beteende switches
 * and the checklist/channel summaries fold through, so the grouping can never
 * drift between surfaces.
 *
 * The groups name activities, not subsystems. "Analysera bifogade filer" is a
 * thing an operator wants; "Verktyg" was a bucket for whatever was left. The
 * twelve underlying bundles are untouched — a grant still carries the same
 * capabilities, and `CAPABILITY_REQUIRES` still governs them.
 *
 * Two constraints the unit test pins:
 *   - the groups partition SERVICE_CAPABILITIES exactly (no capability is
 *     unreachable from the UI, none is reachable from two groups);
 *   - toggling a group as a unit always satisfies `CAPABILITY_REQUIRES`, so
 *     `introspection` has to travel with the retrieval capabilities.
 */
import type { Capability } from "@/lib/mcp/tools/capabilities";

export const SERVICE_CAPABILITY_GROUPS = {
  answerFromKnowledge: ["knowledge", "deep_retrieve", "overview", "deep_research", "introspection"],
  analyzeFiles: ["file_workbench"],
  transcribeAudio: ["audio"],
  queryDatasets: ["tabular"],
  maintainKnowledge: ["ingest"],
  monitoredSources: ["feeds", "eservices"],
  searchOpenData: ["dataportal"],
} as const satisfies Record<string, readonly Capability[]>;

export type ServiceCapabilityGroup = keyof typeof SERVICE_CAPABILITY_GROUPS;

/** Display order: the answering behaviors first, the acquisition ones after. */
export const SERVICE_CAPABILITY_GROUP_ORDER = [
  "answerFromKnowledge",
  "analyzeFiles",
  "transcribeAudio",
  "queryDatasets",
  "maintainKnowledge",
  "monitoredSources",
  "searchOpenData",
] as const satisfies readonly ServiceCapabilityGroup[];

/**
 * Which groups read as "on": any member enabled counts (a service edited via
 * the fine-grained dialog may hold a partial group).
 */
export function enabledGroups(caps: readonly Capability[]): ServiceCapabilityGroup[] {
  const set = new Set(caps);
  return SERVICE_CAPABILITY_GROUP_ORDER.filter((group) =>
    SERVICE_CAPABILITY_GROUPS[group].some((cap) => set.has(cap)),
  );
}

/**
 * Toggle a whole group: on adds every member, off removes every member. Other
 * groups' selections pass through untouched, in SERVICE_CAPABILITIES-stable
 * order (the input order for members already present).
 */
export function toggleGroup(
  caps: readonly Capability[],
  group: ServiceCapabilityGroup,
  on: boolean,
): Capability[] {
  const members = new Set<Capability>(SERVICE_CAPABILITY_GROUPS[group]);
  const kept = caps.filter((cap) => !members.has(cap));
  return on ? [...kept, ...SERVICE_CAPABILITY_GROUPS[group]] : kept;
}

/**
 * The operator-facing behavior vocabulary: the service page talks about three
 * behavior groups (Kunskap / Dataset / Verktyg), while the model stores the
 * full `capabilityScope` list. This is the single mapping both the Beteende
 * switches and the checklist/channel summaries fold through, so the grouping
 * can never drift between surfaces.
 *
 * `introspection` must live in the knowledge group: `CAPABILITY_REQUIRES` ties
 * it to the retrieval capabilities, so toggling the group as a unit always
 * satisfies the dependency validator (pinned by the unit test).
 */
import type { Capability } from "@/lib/mcp/tools/capabilities";

export const SERVICE_CAPABILITY_GROUPS = {
  knowledge: ["knowledge", "deep_retrieve", "overview", "deep_research", "introspection"],
  dataset: ["tabular", "dataportal"],
  tools: ["file_workbench", "audio", "ingest", "feeds", "eservices"],
} as const satisfies Record<string, readonly Capability[]>;

export type ServiceCapabilityGroup = keyof typeof SERVICE_CAPABILITY_GROUPS;

export const SERVICE_CAPABILITY_GROUP_ORDER = [
  "knowledge",
  "dataset",
  "tools",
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

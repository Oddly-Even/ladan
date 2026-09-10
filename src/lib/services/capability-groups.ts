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
import {
  PUBLIC_CHANNEL_FORBIDDEN_CAPABILITIES,
  type Capability,
} from "@/lib/mcp/tools/capabilities";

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

/**
 * The capabilities in `caps` a PUBLIC (anonymous) channel may never carry —
 * the one predicate behind the publish gate, the update-time guard, and the
 * chooser's disabled card, so the three can never disagree.
 */
export function publicChannelBlockers(caps: readonly Capability[]): Capability[] {
  return caps.filter((cap) => PUBLIC_CHANNEL_FORBIDDEN_CAPABILITIES.has(cap));
}

/** The operator-vocabulary groups those blockers belong to (for the reason line). */
export function publicChannelBlockingGroups(caps: readonly Capability[]): ServiceCapabilityGroup[] {
  const blocked = new Set(publicChannelBlockers(caps));
  return SERVICE_CAPABILITY_GROUP_ORDER.filter((group) =>
    SERVICE_CAPABILITY_GROUPS[group].some((cap) => blocked.has(cap)),
  );
}

/**
 * Which behavior groups make each runtime-policy control live, mirroring the
 * runtime surface wiring (src/lib/runtime/surface.ts): the synthesis and
 * groundedness models run under the answering ladder AND the file workbench's
 * qa/summarize; rerank, the authority floor and no-mix ride only on knowledge
 * retrieval; the transcription model only on the audio tools. A control whose
 * groups are all off changes nothing on the wire — the policy section dims it
 * and says so. `resultUi` is deliberately absent: it rides on tools from every
 * group, so it is always live.
 */
export const RUNTIME_POLICY_CONTROL_GROUPS = {
  completion: ["answerFromKnowledge", "analyzeFiles"],
  groundedness: ["answerFromKnowledge", "analyzeFiles"],
  groundednessSample: ["answerFromKnowledge", "analyzeFiles"],
  rerank: ["answerFromKnowledge"],
  transcription: ["transcribeAudio"],
  authorityFloor: ["answerFromKnowledge"],
  noMix: ["answerFromKnowledge"],
} as const satisfies Record<string, readonly ServiceCapabilityGroup[]>;

export type RuntimePolicyControl = keyof typeof RUNTIME_POLICY_CONTROL_GROUPS;

/** Whether any enabled behavior group actually consumes the given policy control. */
export function policyControlInUse(
  control: RuntimePolicyControl,
  caps: readonly Capability[],
): boolean {
  const on = new Set(enabledGroups(caps));
  return RUNTIME_POLICY_CONTROL_GROUPS[control].some((group) => on.has(group));
}

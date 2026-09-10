/**
 * The service page's behavior-group vocabulary over `capabilityScope`. The
 * groups name ACTIVITIES an operator wants ("analysera bifogade filer"), not
 * subsystems. Pins the two invariants the Beteende switches rely on: the groups
 * exactly partition SERVICE_CAPABILITIES, and toggling a whole group can never
 * produce a capability list the dependency validator rejects (which is why
 * `introspection` must live with its retrieval prerequisites).
 */
import { describe, expect, it } from "vitest";

import { unsatisfiedCapabilityDependencies } from "@/lib/mcp/tools/capabilities";
import { SERVICE_CAPABILITIES } from "@/lib/schemas/service";
import {
  SERVICE_CAPABILITY_GROUPS,
  SERVICE_CAPABILITY_GROUP_ORDER,
  enabledGroups,
  publicChannelBlockers,
  publicChannelBlockingGroups,
  toggleGroup,
} from "@/lib/services/capability-groups";

describe("SERVICE_CAPABILITY_GROUPS", () => {
  it("exactly partitions SERVICE_CAPABILITIES", () => {
    const all = SERVICE_CAPABILITY_GROUP_ORDER.flatMap((g) => SERVICE_CAPABILITY_GROUPS[g]);
    expect([...all].sort()).toEqual([...SERVICE_CAPABILITIES].sort());
    expect(new Set(all).size).toBe(all.length);
  });

  it("keeps introspection with its retrieval prerequisites", () => {
    expect(SERVICE_CAPABILITY_GROUPS.answerFromKnowledge).toContain("introspection");
  });
});

describe("enabledGroups", () => {
  it("reads a group as on when any member is enabled", () => {
    expect(enabledGroups(["knowledge"])).toEqual(["answerFromKnowledge"]);
    expect(enabledGroups(["dataportal"])).toEqual(["searchOpenData"]);
    // Returned in display order, not input order.
    expect(enabledGroups(["audio", "tabular", "knowledge"])).toEqual([
      "answerFromKnowledge",
      "transcribeAudio",
      "queryDatasets",
    ]);
    expect(enabledGroups([])).toEqual([]);
  });
});

describe("toggleGroup", () => {
  it("on adds every member; off removes every member", () => {
    const on = toggleGroup(["knowledge"], "queryDatasets", true);
    expect(on).toEqual(["knowledge", ...SERVICE_CAPABILITY_GROUPS.queryDatasets]);
    const off = toggleGroup(on, "queryDatasets", false);
    expect(off).toEqual(["knowledge"]);
  });

  it("removes partial group selections when toggled off", () => {
    expect(toggleGroup(["knowledge", "tabular"], "queryDatasets", false)).toEqual(["knowledge"]);
  });

  it("never yields a dependency violation, for any group flip from any group state", () => {
    // Every on/off combination of the groups × toggling each group both ways —
    // the whole state space the switches can reach.
    const combinations = 1 << SERVICE_CAPABILITY_GROUP_ORDER.length;
    for (let mask = 0; mask < combinations; mask++) {
      const caps = SERVICE_CAPABILITY_GROUP_ORDER.flatMap((group, i) =>
        mask & (1 << i) ? [...SERVICE_CAPABILITY_GROUPS[group]] : [],
      );
      for (const group of SERVICE_CAPABILITY_GROUP_ORDER) {
        for (const next of [true, false]) {
          expect(unsatisfiedCapabilityDependencies(toggleGroup(caps, group, next))).toEqual([]);
        }
      }
    }
  });
});

describe("publicChannelBlockingGroups", () => {
  it("names the session-intake groups in operator vocabulary, and nothing else", () => {
    expect(publicChannelBlockingGroups(["knowledge", "file_workbench"])).toEqual(["analyzeFiles"]);
    expect(publicChannelBlockingGroups(["audio"])).toEqual(["transcribeAudio"]);
    expect(publicChannelBlockingGroups(["ingest"])).toEqual(["maintainKnowledge"]);
    expect(publicChannelBlockingGroups(["knowledge", "tabular", "dataportal"])).toEqual([]);
  });

  it("follows the display order when several groups block", () => {
    expect(publicChannelBlockers(["ingest", "file_workbench"])).toEqual([
      "ingest",
      "file_workbench",
    ]);
    expect(publicChannelBlockingGroups(["ingest", "file_workbench"])).toEqual([
      "analyzeFiles",
      "maintainKnowledge",
    ]);
  });
});

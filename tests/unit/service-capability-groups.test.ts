/**
 * The service page's behavior-group vocabulary (Kunskap / Dataset / Verktyg)
 * over `capabilityScope`. Pins the two invariants the Beteende switches rely
 * on: the groups exactly partition SERVICE_CAPABILITIES, and toggling a whole
 * group can never produce a capability list the dependency validator rejects
 * (which is why `introspection` must live with its retrieval prerequisites).
 */
import { describe, expect, it } from "vitest";

import { unsatisfiedCapabilityDependencies } from "@/lib/mcp/tools/capabilities";
import { SERVICE_CAPABILITIES } from "@/lib/schemas/service";
import {
  SERVICE_CAPABILITY_GROUPS,
  SERVICE_CAPABILITY_GROUP_ORDER,
  enabledGroups,
  toggleGroup,
} from "@/lib/services/capability-groups";

describe("SERVICE_CAPABILITY_GROUPS", () => {
  it("exactly partitions SERVICE_CAPABILITIES", () => {
    const all = SERVICE_CAPABILITY_GROUP_ORDER.flatMap((g) => SERVICE_CAPABILITY_GROUPS[g]);
    expect([...all].sort()).toEqual([...SERVICE_CAPABILITIES].sort());
    expect(new Set(all).size).toBe(all.length);
  });

  it("keeps introspection with its retrieval prerequisites", () => {
    expect(SERVICE_CAPABILITY_GROUPS.knowledge).toContain("introspection");
  });
});

describe("enabledGroups", () => {
  it("reads a group as on when any member is enabled", () => {
    expect(enabledGroups(["knowledge"])).toEqual(["knowledge"]);
    expect(enabledGroups(["dataportal"])).toEqual(["dataset"]);
    expect(enabledGroups(["knowledge", "tabular", "audio"])).toEqual([
      "knowledge",
      "dataset",
      "tools",
    ]);
    expect(enabledGroups([])).toEqual([]);
  });
});

describe("toggleGroup", () => {
  it("on adds every member; off removes every member", () => {
    const on = toggleGroup(["knowledge"], "dataset", true);
    expect(on).toEqual(["knowledge", ...SERVICE_CAPABILITY_GROUPS.dataset]);
    const off = toggleGroup(on, "dataset", false);
    expect(off).toEqual(["knowledge"]);
  });

  it("removes partial group selections when toggled off", () => {
    expect(toggleGroup(["knowledge", "tabular"], "dataset", false)).toEqual(["knowledge"]);
  });

  it("never yields a dependency violation, for any group flip from any group state", () => {
    // Every on/off combination of the three groups × toggling each group both
    // ways — the whole state space the switches can reach.
    for (let mask = 0; mask < 8; mask++) {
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

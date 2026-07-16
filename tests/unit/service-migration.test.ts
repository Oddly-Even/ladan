/**
 * Migration eligibility — the pure classification behind the migration inbox
 * and the idempotent auto-adoption. Safe = non-empty explicit collections +
 * explicit non-privileged capabilities + one identifiable channel mode;
 * everything else is blocked with named reasons.
 */
import { describe, expect, it } from "vitest";

import { candidateChannelMode, classifyForMigration } from "@/lib/services/migration";
import type { ServiceCandidate } from "@/lib/services/candidates";

function candidate(overrides: Partial<ServiceCandidate> = {}): ServiceCandidate {
  return {
    apiKeyId: "g1",
    name: "Kolada-assistenten",
    groupLabel: null,
    channels: [{ type: "mcp" }],
    state: "active",
    collections: [{ id: "c1", slug: "kolada", name: "Kolada" }],
    unrestricted: false,
    needsReview: [],
    ...overrides,
  };
}

describe("classifyForMigration", () => {
  it("accepts an exact-scope grant with explicit non-privileged capabilities", () => {
    const verdict = classifyForMigration(candidate(), ["knowledge", "tabular"]);
    expect(verdict).toEqual({
      eligible: true,
      mode: "direct_mcp",
      capabilities: ["knowledge", "tabular"],
    });
  });

  it("blocks unrestricted grants", () => {
    const verdict = classifyForMigration(candidate({ unrestricted: true, collections: [] }), [
      "knowledge",
    ]);
    expect(verdict).toEqual({ eligible: false, reasons: ["unrestricted"] });
  });

  it("blocks implicit (null) capability scopes — never silently widened", () => {
    const verdict = classifyForMigration(candidate(), null);
    expect(verdict).toEqual({ eligible: false, reasons: ["implicitCapabilities"] });
  });

  it("blocks privileged control-plane capabilities", () => {
    const verdict = classifyForMigration(candidate(), ["knowledge", "management"]);
    expect(verdict).toEqual({ eligible: false, reasons: ["privileged"] });
  });

  it("collects multiple reasons at once", () => {
    const verdict = classifyForMigration(candidate({ unrestricted: true, collections: [] }), null);
    expect(verdict).toEqual({
      eligible: false,
      reasons: ["unrestricted", "implicitCapabilities"],
    });
  });

  it("maps every candidate channel to its stored mode", () => {
    expect(candidateChannelMode(candidate({ channels: [{ type: "mcp" }] }))).toBe("direct_mcp");
    expect(
      candidateChannelMode(
        candidate({
          channels: [
            {
              type: "integration",
              targetType: "eneo",
              vendorLabel: "Eneo",
              connectionLabel: null,
              hubHref: null,
            },
          ],
        }),
      ),
    ).toBe("managed_integration");
    expect(
      candidateChannelMode(
        candidate({ channels: [{ type: "chat", endpointId: "e1", slug: "chat", name: "Chat" }] }),
      ),
    ).toBe("completion_chat");
  });

  it("blocks a grant that serves multiple delivery modes", () => {
    const verdict = classifyForMigration(
      candidate({
        channels: [{ type: "mcp" }, { type: "chat", endpointId: "e1", slug: "chat", name: "Chat" }],
      }),
      ["knowledge"],
    );
    expect(verdict).toEqual({ eligible: false, reasons: ["multipleDeliveries"] });
  });
});

/**
 * Service readiness fold — the derived vocabulary behind /services/[slug].
 * Act-on-worst: declaration holes ⇒ incomplete; drift/revocation/failing
 * sources ⇒ attention; otherwise ready.
 */
import { describe, expect, it } from "vitest";

import { resolveServiceReadiness, type ChannelReadinessInput } from "@/lib/services/readiness";

function channel(overrides: Partial<ChannelReadinessInput> = {}): ChannelReadinessInput {
  return {
    apiKeyId: "g1",
    label: "Eneo-kanalen",
    grantRevoked: false,
    deliveryState: "active",
    grantCollectionIds: ["col-1"],
    unrestricted: false,
    ...overrides,
  };
}

describe("resolveServiceReadiness", () => {
  it("is ready with declared knowledge and a live channel", () => {
    const r = resolveServiceReadiness({
      declaredCollectionIds: ["col-1"],
      channels: [channel()],
      sourceAttention: [],
    });
    expect(r).toEqual({ state: "ready", issues: [] });
  });

  it("is incomplete without knowledge and without channels", () => {
    const r = resolveServiceReadiness({
      declaredCollectionIds: [],
      channels: [],
      sourceAttention: [],
    });
    expect(r.state).toBe("incomplete");
    expect(r.issues.map((i) => i.kind).sort()).toEqual(["noChannel", "noKnowledge"]);
  });

  it("an approved unrestricted channel satisfies the knowledge requirement", () => {
    const r = resolveServiceReadiness({
      declaredCollectionIds: [],
      channels: [channel({ unrestricted: true, grantCollectionIds: [] })],
      sourceAttention: [],
    });
    expect(r).toEqual({ state: "ready", issues: [] });
  });

  it("knowledge without a channel reads as 'indexed but not published'", () => {
    const r = resolveServiceReadiness({
      declaredCollectionIds: ["col-1"],
      channels: [],
      sourceAttention: [],
    });
    expect(r.state).toBe("incomplete");
    expect(r.issues).toEqual([{ kind: "noChannel" }]);
  });

  it("flags drifted, waiting, and revoked channels", () => {
    const r = resolveServiceReadiness({
      declaredCollectionIds: ["col-1"],
      channels: [
        channel({ apiKeyId: "g1", label: "A", deliveryState: "outOfSync" }),
        channel({ apiKeyId: "g2", label: "B", deliveryState: "waiting" }),
        channel({ apiKeyId: "g3", label: "C", grantRevoked: true }),
      ],
      sourceAttention: [],
    });
    expect(r.state).toBe("attention");
    expect(r.issues.map((i) => i.kind).sort()).toEqual([
      "channelOutOfSync",
      "channelRevoked",
      "channelWaiting",
    ]);
  });

  it("flags a grant widened past the service's knowledge after attach", () => {
    const r = resolveServiceReadiness({
      declaredCollectionIds: ["col-1"],
      channels: [channel({ grantCollectionIds: ["col-1", "col-2", "col-3"] })],
      sourceAttention: [],
    });
    expect(r.state).toBe("attention");
    expect(r.issues).toEqual([
      { kind: "channelScopeExceeded", channelLabel: "Eneo-kanalen", apiKeyId: "g1", outside: 2 },
    ]);
  });

  it("does not scope-flag approved unrestricted channels", () => {
    const r = resolveServiceReadiness({
      declaredCollectionIds: ["col-1"],
      channels: [channel({ unrestricted: true, grantCollectionIds: [] })],
      sourceAttention: [],
    });
    expect(r.state).toBe("ready");
  });

  it("folds failing sources in declared collections, ignores other collections", () => {
    const r = resolveServiceReadiness({
      declaredCollectionIds: ["col-1"],
      channels: [channel()],
      sourceAttention: [
        { collectionId: "col-1", count: 2 },
        { collectionId: "col-other", count: 9 },
      ],
    });
    expect(r.state).toBe("attention");
    expect(r.issues).toEqual([{ kind: "sourceAttention", collectionId: "col-1", count: 2 }]);
  });
});

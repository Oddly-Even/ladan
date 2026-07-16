/**
 * Service readiness fold — the derived vocabulary behind /services/[slug].
 * Act-on-worst: declaration holes ⇒ incomplete; drift/revocation/failing
 * sources ⇒ attention; otherwise ready. A missing audience is a
 * recommendation — it NEVER affects the state fold.
 */
import { describe, expect, it } from "vitest";

import {
  resolveServiceReadiness,
  type ChannelReadinessInput,
  type ServiceReadinessInputs,
} from "@/lib/services/readiness";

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

function inputs(overrides: Partial<ServiceReadinessInputs> = {}): ServiceReadinessInputs {
  return {
    declaredCollectionIds: ["col-1"],
    channels: [channel()],
    sourceAttention: [],
    audience: "Analytiker",
    ...overrides,
  };
}

describe("resolveServiceReadiness", () => {
  it("is ready with declared knowledge and a live channel", () => {
    const r = resolveServiceReadiness(inputs());
    expect(r).toEqual({ state: "ready", issues: [], recommendations: [] });
  });

  it("is incomplete without knowledge and without channels", () => {
    const r = resolveServiceReadiness(inputs({ declaredCollectionIds: [], channels: [] }));
    expect(r.state).toBe("incomplete");
    expect(r.issues.map((i) => i.kind).sort()).toEqual(["noChannel", "noKnowledge"]);
  });

  it("an unrestricted channel never substitutes for declared service knowledge", () => {
    const r = resolveServiceReadiness(
      inputs({
        declaredCollectionIds: [],
        channels: [channel({ unrestricted: true, grantCollectionIds: [] })],
      }),
    );
    expect(r.state).toBe("incomplete");
    expect(r.issues.map((issue) => issue.kind).sort()).toEqual([
      "channelUnrestricted",
      "noKnowledge",
    ]);
  });

  it("knowledge without a channel reads as 'indexed but not published'", () => {
    const r = resolveServiceReadiness(inputs({ channels: [] }));
    expect(r.state).toBe("incomplete");
    expect(r.issues).toEqual([{ kind: "noChannel" }]);
  });

  it("flags drifted, waiting, and revoked channels", () => {
    const r = resolveServiceReadiness(
      inputs({
        channels: [
          channel({ apiKeyId: "g1", label: "A", deliveryState: "outOfSync" }),
          channel({ apiKeyId: "g2", label: "B", deliveryState: "waiting" }),
          channel({ apiKeyId: "g3", label: "C", grantRevoked: true }),
        ],
      }),
    );
    expect(r.state).toBe("attention");
    expect(r.issues.map((i) => i.kind).sort()).toEqual([
      "channelOutOfSync",
      "channelRevoked",
      "channelWaiting",
    ]);
  });

  it("flags a grant widened past the service's knowledge after attach", () => {
    const r = resolveServiceReadiness(
      inputs({ channels: [channel({ grantCollectionIds: ["col-1", "col-2", "col-3"] })] }),
    );
    expect(r.state).toBe("attention");
    expect(r.issues).toEqual([
      { kind: "channelScopeExceeded", channelLabel: "Eneo-kanalen", apiKeyId: "g1", outside: 2 },
    ]);
  });

  it("flags unrestricted channels", () => {
    const r = resolveServiceReadiness(
      inputs({ channels: [channel({ unrestricted: true, grantCollectionIds: [] })] }),
    );
    expect(r.state).toBe("attention");
    expect(r.issues).toEqual([
      { kind: "channelUnrestricted", channelLabel: "Eneo-kanalen", apiKeyId: "g1" },
    ]);
  });

  it("flags channels missing declared knowledge", () => {
    const r = resolveServiceReadiness(
      inputs({
        declaredCollectionIds: ["col-1", "col-2"],
        channels: [channel({ grantCollectionIds: ["col-1"] })],
      }),
    );
    expect(r.state).toBe("attention");
    expect(r.issues).toEqual([
      {
        kind: "channelScopeMissing",
        channelLabel: "Eneo-kanalen",
        apiKeyId: "g1",
        missing: 1,
      },
    ]);
  });

  it("folds failing sources in declared collections, ignores other collections", () => {
    const r = resolveServiceReadiness(
      inputs({
        sourceAttention: [
          { collectionId: "col-1", count: 2 },
          { collectionId: "col-other", count: 9 },
        ],
      }),
    );
    expect(r.state).toBe("attention");
    expect(r.issues).toEqual([{ kind: "sourceAttention", collectionId: "col-1", count: 2 }]);
  });

  it("recommends setting an audience without ever blocking readiness", () => {
    for (const audience of [null, "", "   "]) {
      const r = resolveServiceReadiness(inputs({ audience }));
      expect(r.state).toBe("ready");
      expect(r.issues).toEqual([]);
      expect(r.recommendations).toEqual([{ kind: "audienceMissing" }]);
    }
  });

  it("keeps the audience recommendation independent of the state fold", () => {
    const incomplete = resolveServiceReadiness(
      inputs({ declaredCollectionIds: [], channels: [], audience: null }),
    );
    expect(incomplete.state).toBe("incomplete");
    expect(incomplete.recommendations).toEqual([{ kind: "audienceMissing" }]);

    const attention = resolveServiceReadiness(
      inputs({ channels: [channel({ deliveryState: "outOfSync" })], audience: null }),
    );
    expect(attention.state).toBe("attention");
    expect(attention.recommendations).toEqual([{ kind: "audienceMissing" }]);
  });

  it("has no recommendations when the audience is set", () => {
    const r = resolveServiceReadiness(inputs({ audience: "Handläggare på bygglov" }));
    expect(r.recommendations).toEqual([]);
  });
});

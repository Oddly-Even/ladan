/**
 * Service lifecycle fold — the derived vocabulary behind /services and
 * /services/[slug]. Declaration holes ⇒ draft; in-flight work on an unusable
 * service ⇒ building; in-flight work on a usable one ⇒ updating; failures,
 * drift, revocation, scope mismatch, or an unreviewed migration ⇒ attention;
 * otherwise ready. A missing audience is a recommendation — it NEVER affects
 * the state fold.
 */
import { describe, expect, it } from "vitest";

import {
  resolveServiceLifecycle,
  type ChannelLifecycleInput,
  type ServiceLifecycleInputs,
} from "@/lib/services/lifecycle";

function channel(overrides: Partial<ChannelLifecycleInput> = {}): ChannelLifecycleInput {
  return {
    apiKeyId: "g1",
    label: "Eneo-kanalen",
    mode: "managed_integration",
    grantRevoked: false,
    deliveryState: "active",
    grantCollectionIds: ["col-1"],
    unrestricted: false,
    grantCapabilities: ["knowledge"],
    grantSurfaces: ["mcp"],
    deliveredKinds: ["integration"],
    hasPublicationTarget: true,
    lastOperationError: null,
    ...overrides,
  };
}

function inputs(overrides: Partial<ServiceLifecycleInputs> = {}): ServiceLifecycleInputs {
  return {
    declaredCollectionIds: ["col-1"],
    capabilityScope: ["knowledge"],
    channels: [channel()],
    sourceAttention: [],
    purpose: "Svarar på analytikers frågor",
    audience: "Analytiker",
    documents: { ready: 10, pending: 0, failed: 0 },
    origin: "created",
    migrationReviewed: false,
    ...overrides,
  };
}

describe("resolveServiceLifecycle", () => {
  it("is ready with knowledge, indexed documents, and a live exact-scope channel", () => {
    const r = resolveServiceLifecycle(inputs());
    expect(r.state).toBe("ready");
    expect(r.issues).toEqual([]);
    expect(r.progress).toEqual({
      readyDocuments: 10,
      pendingDocuments: 0,
      failedDocuments: 0,
      publishPending: false,
    });
  });

  it("is draft without knowledge and without channels", () => {
    const r = resolveServiceLifecycle(inputs({ declaredCollectionIds: [], channels: [] }));
    expect(r.state).toBe("draft");
    expect(r.issues.map((i) => i.kind).sort()).toEqual(["noChannel", "noKnowledge"]);
  });

  it("is draft with knowledge and a channel but no documents at all", () => {
    const r = resolveServiceLifecycle(inputs({ documents: { ready: 0, pending: 0, failed: 0 } }));
    expect(r.state).toBe("draft");
    expect(r.issues).toEqual([{ kind: "noDocuments" }]);
  });

  it("declaration holes dominate everything else — a half-assembled service is a draft", () => {
    const r = resolveServiceLifecycle(
      inputs({ channels: [], documents: { ready: 0, pending: 3, failed: 2 } }),
    );
    expect(r.state).toBe("draft");
    expect(r.issues.map((i) => i.kind)).toContain("noChannel");
  });

  it("is building while uploads index and nothing is usable yet", () => {
    const r = resolveServiceLifecycle(inputs({ documents: { ready: 0, pending: 10, failed: 0 } }));
    expect(r.state).toBe("building");
    expect(r.progress.pendingDocuments).toBe(10);
  });

  it("is building while a publish is in flight and no document is indexed", () => {
    const r = resolveServiceLifecycle(
      inputs({
        documents: { ready: 0, pending: 0, failed: 0 },
        channels: [channel({ deliveryState: "waiting" })],
      }),
    );
    expect(r.state).toBe("building");
    expect(r.progress.publishPending).toBe(true);
    // The in-flight window is not drift — no channelWaiting issue.
    expect(r.issues.map((i) => i.kind)).toEqual(["noDocuments"]);
  });

  it("is updating when a usable service indexes new content", () => {
    const r = resolveServiceLifecycle(inputs({ documents: { ready: 7, pending: 3, failed: 0 } }));
    expect(r.state).toBe("updating");
    expect(r.progress).toMatchObject({ readyDocuments: 7, pendingDocuments: 3 });
  });

  it("a failed publish is attention with the error carried, never swallowed", () => {
    const r = resolveServiceLifecycle(
      inputs({
        channels: [channel({ deliveryState: "waiting", lastOperationError: "Eneo 502" })],
      }),
    );
    expect(r.state).toBe("attention");
    expect(r.issues).toContainEqual({
      kind: "channelOperationFailed",
      channelLabel: "Eneo-kanalen",
      apiKeyId: "g1",
      error: "Eneo 502",
    });
    // The failed channel is not double-reported as waiting.
    expect(r.issues.map((i) => i.kind)).not.toContain("channelWaiting");
    expect(r.progress.publishPending).toBe(false);
  });

  it("failed documents are attention even while others still index", () => {
    const r = resolveServiceLifecycle(inputs({ documents: { ready: 5, pending: 3, failed: 2 } }));
    expect(r.state).toBe("attention");
    expect(r.issues).toContainEqual({ kind: "documentsFailed", count: 2 });
  });

  it("an unreviewed migrated service is attention until confirmed", () => {
    const r = resolveServiceLifecycle(inputs({ origin: "migrated" }));
    expect(r.state).toBe("attention");
    expect(r.issues).toContainEqual({ kind: "migrationUnreviewed" });

    const reviewed = resolveServiceLifecycle(
      inputs({ origin: "migrated", migrationReviewed: true }),
    );
    expect(reviewed.state).toBe("ready");
  });

  it("flags drifted and revoked channels", () => {
    const r = resolveServiceLifecycle(
      inputs({
        channels: [
          channel({ apiKeyId: "g1", label: "A", deliveryState: "outOfSync" }),
          channel({ apiKeyId: "g3", label: "C", grantRevoked: true }),
        ],
      }),
    );
    expect(r.state).toBe("attention");
    expect(r.issues.map((i) => i.kind).sort()).toEqual(["channelOutOfSync", "channelRevoked"]);
  });

  it("a managed channel that lost its downstream after publish is waiting ⇒ attention", () => {
    const r = resolveServiceLifecycle(
      inputs({
        channels: [channel({ deliveryState: "waiting", hasPublicationTarget: false })],
      }),
    );
    expect(r.state).toBe("attention");
    expect(r.issues.map((i) => i.kind)).toEqual(["channelWaiting"]);
  });

  it("a direct MCP channel is never 'waiting' — inbound-only channels have no downstream", () => {
    const r = resolveServiceLifecycle(
      inputs({
        channels: [
          channel({
            mode: "direct_mcp",
            deliveryState: "waiting",
            hasPublicationTarget: false,
            deliveredKinds: [],
          }),
        ],
      }),
    );
    expect(r.state).toBe("ready");
    expect(r.issues).toEqual([]);
  });

  it("flags a grant widened past the service's knowledge after attach", () => {
    const r = resolveServiceLifecycle(
      inputs({ channels: [channel({ grantCollectionIds: ["col-1", "col-2", "col-3"] })] }),
    );
    expect(r.state).toBe("attention");
    expect(r.issues).toEqual([
      { kind: "channelScopeExceeded", channelLabel: "Eneo-kanalen", apiKeyId: "g1", outside: 2 },
    ]);
  });

  it("flags unrestricted channels", () => {
    const r = resolveServiceLifecycle(
      inputs({ channels: [channel({ unrestricted: true, grantCollectionIds: null })] }),
    );
    expect(r.state).toBe("attention");
    expect(r.issues).toEqual([
      { kind: "channelUnrestricted", channelLabel: "Eneo-kanalen", apiKeyId: "g1" },
    ]);
  });

  it("a workbench-only service with a live channel is ready, not an eternal draft", () => {
    // Nothing to index, nothing to wait for: the service serves the moment its
    // channel is up. Corpus-shaped issues must not apply to it.
    const r = resolveServiceLifecycle(
      inputs({
        capabilityScope: ["file_workbench"],
        declaredCollectionIds: [],
        documents: { ready: 0, pending: 0, failed: 0 },
        channels: [
          channel({
            unrestricted: false,
            grantCollectionIds: [],
            grantCapabilities: ["file_workbench"],
          }),
        ],
      }),
    );
    expect(r.state).toBe("ready");
    expect(r.issues.map((i) => i.kind)).not.toContain("noKnowledge");
    expect(r.issues.map((i) => i.kind)).not.toContain("noDocuments");
  });

  it("still flags missing knowledge when the behavior READS a corpus", () => {
    const r = resolveServiceLifecycle(
      inputs({
        capabilityScope: ["knowledge"],
        declaredCollectionIds: [],
        documents: { ready: 0, pending: 0, failed: 0 },
        channels: [channel({ grantCollectionIds: [] })],
      }),
    );
    expect(r.state).toBe("draft");
    expect(r.issues.map((i) => i.kind)).toContain("noKnowledge");
    expect(r.issues.map((i) => i.kind)).toContain("noDocuments");
  });

  it("does NOT flag a channel whose ceiling is explicitly empty", () => {
    // `[]` is a real ceiling reaching nothing, not "everything". A service with
    // no declared knowledge (an ephemeral file-analysis service) is exactly
    // scoped, so there is no scope issue to raise.
    const r = resolveServiceLifecycle(
      inputs({
        declaredCollectionIds: [],
        channels: [channel({ unrestricted: false, grantCollectionIds: [] })],
      }),
    );
    expect(r.issues.filter((i) => i.kind.startsWith("channel"))).toEqual([]);
  });

  it("flags channels missing declared knowledge", () => {
    const r = resolveServiceLifecycle(
      inputs({
        declaredCollectionIds: ["col-1", "col-2"],
        channels: [channel({ grantCollectionIds: ["col-1"] })],
      }),
    );
    expect(r.state).toBe("attention");
    expect(r.issues).toEqual([
      { kind: "channelScopeMissing", channelLabel: "Eneo-kanalen", apiKeyId: "g1", missing: 1 },
    ]);
  });

  it("flags a grant whose capability ceiling drifted from the service's behavior policy", () => {
    const r = resolveServiceLifecycle(
      inputs({
        capabilityScope: ["knowledge"],
        channels: [channel({ grantCapabilities: ["knowledge", "audio"] })],
      }),
    );
    expect(r.state).toBe("attention");
    expect(r.issues).toEqual([
      { kind: "channelCapabilityMismatch", channelLabel: "Eneo-kanalen", apiKeyId: "g1" },
    ]);

    const missing = resolveServiceLifecycle(
      inputs({
        capabilityScope: ["knowledge", "audio"],
        channels: [channel({ grantCapabilities: ["knowledge"] })],
      }),
    );
    expect(missing.state).toBe("attention");
    expect(missing.issues.map((i) => i.kind)).toEqual(["channelCapabilityMismatch"]);
  });

  it("capability order does not matter — set equality, not array equality", () => {
    const r = resolveServiceLifecycle(
      inputs({
        capabilityScope: ["audio", "knowledge"],
        channels: [channel({ grantCapabilities: ["knowledge", "audio"] })],
      }),
    );
    expect(r.state).toBe("ready");
    expect(r.issues).toEqual([]);
  });

  it("flags a downstream surface the channel mode does not declare", () => {
    // A direct-MCP channel's grant got provisioned to an integration behind
    // the service's back.
    const r = resolveServiceLifecycle(
      inputs({
        channels: [channel({ mode: "direct_mcp", deliveredKinds: ["integration"] })],
      }),
    );
    expect(r.state).toBe("attention");
    expect(r.issues).toEqual([
      {
        kind: "channelModeMismatch",
        channelLabel: "Eneo-kanalen",
        apiKeyId: "g1",
        mode: "direct_mcp",
        reason: "delivery",
        delivered: "integration",
      },
    ]);

    // A managed channel whose grant also backs a chat endpoint.
    const chatBehind = resolveServiceLifecycle(
      inputs({
        channels: [channel({ deliveredKinds: ["integration", "chat"] })],
      }),
    );
    expect(chatBehind.state).toBe("attention");
    expect(chatBehind.issues).toEqual([
      {
        kind: "channelModeMismatch",
        channelLabel: "Eneo-kanalen",
        apiKeyId: "g1",
        mode: "managed_integration",
        reason: "delivery",
        delivered: "chat",
      },
    ]);
  });

  it("flags a channel whose grant surface does not match its mode", () => {
    const directWithoutMcp = resolveServiceLifecycle(
      inputs({
        channels: [channel({ mode: "direct_mcp", grantSurfaces: ["rest"], deliveredKinds: [] })],
      }),
    );
    expect(directWithoutMcp.state).toBe("attention");
    expect(directWithoutMcp.issues).toContainEqual({
      kind: "channelModeMismatch",
      channelLabel: "Eneo-kanalen",
      apiKeyId: "g1",
      mode: "direct_mcp",
      reason: "surface",
    });

    const chatWithMcp = resolveServiceLifecycle(
      inputs({
        channels: [
          channel({
            mode: "completion_chat",
            grantSurfaces: ["mcp"],
            deliveredKinds: ["chat"],
          }),
        ],
      }),
    );
    expect(chatWithMcp.state).toBe("attention");
    expect(chatWithMcp.issues[0]).toMatchObject({
      kind: "channelModeMismatch",
      mode: "completion_chat",
      reason: "surface",
    });
  });

  it("skips capability and mode checks on revoked channels — revocation already explains them", () => {
    const r = resolveServiceLifecycle(
      inputs({
        channels: [
          channel({
            grantRevoked: true,
            grantCapabilities: ["audio"],
            deliveredKinds: ["chat"],
          }),
        ],
      }),
    );
    expect(r.issues.map((i) => i.kind)).toEqual(["channelRevoked"]);
  });

  it("folds failing sources in declared collections, ignores other collections", () => {
    const r = resolveServiceLifecycle(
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

  it("recommends setting an audience without ever blocking the state", () => {
    for (const audience of [null, "", "   "]) {
      const r = resolveServiceLifecycle(inputs({ audience }));
      expect(r.state).toBe("ready");
      expect(r.issues).toEqual([]);
      expect(r.recommendations).toEqual([{ kind: "audienceMissing" }]);
    }
  });

  it("keeps the audience recommendation independent of the state fold", () => {
    const draft = resolveServiceLifecycle(
      inputs({ declaredCollectionIds: [], channels: [], audience: null }),
    );
    expect(draft.state).toBe("draft");
    expect(draft.recommendations).toEqual([{ kind: "audienceMissing" }]);

    const attention = resolveServiceLifecycle(
      inputs({ channels: [channel({ deliveryState: "outOfSync" })], audience: null }),
    );
    expect(attention.state).toBe("attention");
    expect(attention.recommendations).toEqual([{ kind: "audienceMissing" }]);
  });

  it("recommends setting a purpose without ever blocking the state", () => {
    for (const purpose of [null, "", "   "]) {
      const r = resolveServiceLifecycle(inputs({ purpose }));
      expect(r.state).toBe("ready");
      expect(r.issues).toEqual([]);
      expect(r.recommendations).toEqual([{ kind: "purposeMissing" }]);
    }
  });

  it("has no recommendations when purpose and audience are set", () => {
    const r = resolveServiceLifecycle(inputs({ audience: "Handläggare på bygglov" }));
    expect(r.recommendations).toEqual([]);
  });
});

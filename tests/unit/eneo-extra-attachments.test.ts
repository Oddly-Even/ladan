/**
 * The extra-attachments axis, pure parts: the Eneo sweep classification
 * (foreign spaces + duplicate-URL server entries) and the state fold
 * (`mergeExtraIntoState` / `unacknowledgedExtraRefs`) that decides when the
 * upstream state raises `extra_attachments` and when acknowledgment settles
 * it back to `ok`.
 */
import { describe, expect, it } from "vitest";

import { classifyExtraAttachments } from "@/lib/eneo/extra-attachments";
import { mergeDiscoveredIntoState } from "@/lib/integrations/upstream-status";

const OUR_SERVER = { id: "e1", name: "Ladan · handbook", http_url: "https://ladan/mcp/runtime/r1" };

function classify(over: Partial<Parameters<typeof classifyExtraAttachments>[0]> = {}) {
  return classifyExtraAttachments({
    ourServerIds: ["e1"],
    servers: [OUR_SERVER],
    recordedSpaceRefs: new Set(["sp1"]),
    spaces: [],
    ...over,
  });
}

describe("classifyExtraAttachments — personal chat", () => {
  const policyWithOurs = {
    enabled: true,
    servers: [{ mcp_server_id: "e1", is_default_enabled: true }],
  };

  it("flags the personal chat when the policy allowlists our server and Ladan never recorded it", () => {
    const candidates = classify({ personalChatPolicy: policyWithOurs });
    expect(candidates).toEqual([
      { kind: "personal_chat", targetRef: "personal_default_assistant", name: null },
    ]);
  });

  it("never flags a recorded (ladan or adopted) personal chat", () => {
    expect(classify({ personalChatPolicy: policyWithOurs, personalChatRecorded: true })).toEqual(
      [],
    );
  });

  it("ignores an allowlist entry while the tenant's switch is off — Eneo exposes nothing then", () => {
    const off = { enabled: false, servers: [{ mcp_server_id: "e1", is_default_enabled: true }] };
    expect(classify({ personalChatPolicy: off })).toEqual([]);
  });

  it("flags a copied server entry allowlisted in the personal chat — the copy reaches the same tools", () => {
    const copy = { id: "e9", name: "Kopia", http_url: OUR_SERVER.http_url };
    const candidates = classify({
      servers: [OUR_SERVER, copy],
      personalChatPolicy: {
        enabled: true,
        servers: [{ mcp_server_id: "e9", is_default_enabled: true }],
      },
    });
    expect(candidates).toEqual([
      { kind: "server_duplicate", targetRef: "e9", name: "Kopia" },
      { kind: "personal_chat", targetRef: "personal_default_assistant", name: null },
    ]);
  });

  it("an Eneo without the policy (null) contributes nothing", () => {
    expect(classify({ personalChatPolicy: null })).toEqual([]);
  });
});

describe("classifyExtraAttachments", () => {
  it("flags a foreign space carrying our registered server", () => {
    const candidates = classify({
      spaces: [{ id: "sp2", name: "Ekonomi", mcp_servers: [{ id: "e1" }] }],
    });
    expect(candidates).toEqual([{ kind: "space", targetRef: "sp2", name: "Ekonomi" }]);
  });

  it("never flags provisioned reach; adopted spaces are re-reported so wiring stays tracked", () => {
    // sp1 is ladan-provisioned (excluded); sp2 is adopted — it comes back as a
    // candidate on every sweep, and the reconcile layer matches it by key
    // instead of duplicating it, keeping its wired flag truthful.
    const candidates = classify({
      recordedSpaceRefs: new Set(["sp1"]),
      spaces: [
        { id: "sp1", name: "Recorded", mcp_servers: [{ id: "e1" }] },
        { id: "sp2", name: "Adopted", mcp_servers: [{ id: "e1" }] },
      ],
    });
    expect(candidates).toEqual([{ kind: "space", targetRef: "sp2", name: "Adopted" }]);
  });

  it("ignores foreign spaces carrying only unrelated servers", () => {
    const candidates = classify({
      spaces: [{ id: "sp2", name: "Ekonomi", mcp_servers: [{ id: "other" }] }],
    });
    expect(candidates).toEqual([]);
  });

  it("flags a copied server entry on the same runtime URL — the case id-matching cannot see", () => {
    const copy = { id: "e9", name: "Kopia", http_url: OUR_SERVER.http_url };
    const candidates = classify({ servers: [OUR_SERVER, copy] });
    expect(candidates).toEqual([{ kind: "server_duplicate", targetRef: "e9", name: "Kopia" }]);
  });

  it("a foreign space carrying the COPY is flagged too — the copy reaches the same tools", () => {
    const copy = { id: "e9", http_url: OUR_SERVER.http_url };
    const candidates = classify({
      servers: [OUR_SERVER, copy],
      spaces: [{ id: "sp3", name: "Skuggytan", mcp_servers: [{ id: "e9" }] }],
    });
    expect(candidates.map((c) => ({ ref: c.targetRef, kind: c.kind }))).toEqual([
      { ref: "e9", kind: "server_duplicate" },
      { ref: "sp3", kind: "space" },
    ]);
  });

  it("servers without an http_url never participate in duplicate matching", () => {
    const bare = { id: "e9" };
    const candidates = classify({ servers: [{ id: "e1", http_url: undefined }, bare] });
    expect(candidates).toEqual([]);
  });
});

describe("mergeDiscoveredIntoState", () => {
  it("ok + discovered reach raises extra_attachments; none settles to ok", () => {
    expect(mergeDiscoveredIntoState("ok", 1)).toBe("extra_attachments");
    expect(mergeDiscoveredIntoState("ok", 0)).toBe("ok");
  });

  it("a fault always outranks extra reach — a missing space is worse news than a surplus one", () => {
    expect(mergeDiscoveredIntoState("target_missing", 1)).toBe("target_missing");
    expect(mergeDiscoveredIntoState("tools_detached", 1)).toBe("tools_detached");
  });
});

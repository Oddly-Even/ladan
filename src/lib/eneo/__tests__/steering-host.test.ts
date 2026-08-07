import { describe, expect, it } from "vitest";

import { eneoSteeringHost, eneoSteeringHostBase, eneoToolPrefix } from "@/lib/eneo/steering-host";

describe("eneoToolPrefix", () => {
  it("mirrors Eneo's sanitizer: lowercase, non-[a-zA-Z0-9_-] to underscore", () => {
    // "Ladan · Bygglov" -> space, middot, space each become one underscore.
    expect(eneoToolPrefix("Ladan · Bygglov")).toBe("ladan___bygglov");
    // Non-ASCII letters are replaced too, one underscore per character.
    expect(eneoToolPrefix("Ladan · Äldreomsorg")).toBe("ladan____ldreomsorg");
    expect(eneoToolPrefix("my-server_2")).toBe("my-server_2");
  });

  it("counts an astral character once, like Python's per-character sub", () => {
    expect(eneoToolPrefix("a🙂b")).toBe("a_b");
  });

  it("prefixes t_ when the name is empty or starts with a digit", () => {
    expect(eneoToolPrefix("")).toBe("t_");
    expect(eneoToolPrefix("2024 rapporter")).toBe("t_2024_rapporter");
  });
});

describe("eneoSteeringHost", () => {
  it("reports no own knowledge for an assistant with nothing attached", () => {
    const host = eneoSteeringHost({ id: "as1" }, "Ladan · Bygglov");
    expect(host.ownKnowledge).toBe("none");
    expect(host.ownKnowledgeLabels).toBeUndefined();
    expect(host.serverLabel).toBe("Ladan · Bygglov");
    expect(host.toolNamePrefix).toBe("ladan___bygglov");
    expect(host.fileReferenceUrls).toBe(true);
  });

  it("reports tool mode with the built-in tool names when knowledge is attached", () => {
    const host = eneoSteeringHost(
      {
        id: "as1",
        groups: [{ name: "HR" }],
        websites: [{ name: null, url: "https://intranet.example" }],
        integration_knowledge_list: [{ name: "SharePoint" }],
        knowledge_mode: "tool",
      },
      "Ladan · Bygglov",
    );
    expect(host.ownKnowledge).toBe("tools");
    // Mirrors Eneo's own knowledge_source_labels() so both blocks name the same things.
    expect(host.ownKnowledgeLabels).toEqual([
      "Collection 'HR'",
      "Website 'https://intranet.example'",
      "Integration 'SharePoint'",
    ]);
    expect(host.ownKnowledgeToolNames).toContain("knowledge__search_knowledge");
  });

  it("reports inject mode when knowledge is attached but the mode is inject", () => {
    const host = eneoSteeringHost(
      { id: "as1", groups: [{ name: "HR" }], knowledge_mode: "inject" },
      "Ladan · Bygglov",
    );
    expect(host.ownKnowledge).toBe("injected");
    expect(host.ownKnowledgeToolNames).toBeUndefined();
  });

  it("degrades to inject on an Eneo that does not report knowledge_mode", () => {
    const host = eneoSteeringHost({ id: "as1", groups: [{ name: "HR" }] }, "Ladan · Bygglov");
    expect(host.ownKnowledge).toBe("injected");
  });

  it("base carries only the grant-derived half, for the drift fingerprint", () => {
    const base = eneoSteeringHostBase("Ladan · Bygglov");
    expect(base.ownKnowledge).toBe("none");
    expect(base.ownKnowledgeLabels).toBeUndefined();
    expect(base.toolNamePrefix).toBe("ladan___bygglov");
  });
});

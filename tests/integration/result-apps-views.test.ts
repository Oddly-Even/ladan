/**
 * View-side glue for the three render-only result MCP Apps: scope-card
 * (describe_scope), lineage-graph (get_lineage), and citations-panel
 * (overview / research / qa). All render `structuredContent` the tools
 * already emit; the citations panel additionally opens sources via openLink.
 * Unit-tested against fake hosts + jsdom.
 */
import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";

import { attachScopeCardApp } from "@/mcp-apps/scope-card/view";
import { attachLineageGraphApp } from "@/mcp-apps/lineage-graph/view";
import { attachCitationsPanelApp } from "@/mcp-apps/citations-panel/view";
import type { CitationsPanelHost } from "@/mcp-apps/citations-panel/view";

function docWith(mountId: string): Document {
  return new JSDOM(`<!doctype html><body><main id="${mountId}"></main></body>`).window.document;
}

describe("scope-card view glue", () => {
  const payload = {
    count: 1,
    knowledge_spaces: [
      {
        name: "Bygglov",
        description: "Allt om bygglov.",
        example_questions: ["Hur söker jag bygglov?"],
        document_count: 120,
        content_types: { web_page: 100, file: 20 },
        last_updated: "2026-08-01T00:00:00Z",
        datasets: [{ name: "arenden.csv" }],
      },
    ],
  };

  it("renders one card per knowledge space with counts, questions, and datasets", () => {
    const doc = docWith("scope-card");
    const host: Parameters<typeof attachScopeCardApp>[0] = {};
    attachScopeCardApp(host, doc);
    host.ontoolresult!({ structuredContent: payload });

    expect(doc.querySelectorAll(".scope__card")).toHaveLength(1);
    expect(doc.querySelector(".scope__name")?.textContent).toBe("Bygglov");
    expect(doc.querySelector(".scope__counts")?.textContent).toContain("120 documents");
    expect(doc.querySelector(".scope__counts")?.textContent).toContain("web_page: 100");
    expect(doc.querySelector(".scope__questions li")?.textContent).toBe("Hur söker jag bygglov?");
    expect(doc.querySelector(".scope__chip")?.textContent).toBe("arenden.csv");
  });

  it("localizes chrome and ignores malformed payloads", () => {
    const doc = docWith("scope-card");
    const host: Parameters<typeof attachScopeCardApp>[0] = {
      getHostContext: () => ({ locale: "sv-SE" }),
    };
    attachScopeCardApp(host, doc);
    host.ontoolresult!({ structuredContent: payload });
    expect(doc.querySelector(".scope__counts")?.textContent).toContain("120 dokument");

    host.ontoolresult!({ structuredContent: { nonsense: true } });
    expect(doc.querySelectorAll(".scope__card")).toHaveLength(1);
  });
});

describe("lineage-graph view glue", () => {
  const payload = {
    found: true,
    source: { id: "s1", kind: "crawl", name: "kommun.se" },
    last_crawl_run: { id: "r1", status: "completed", pages_count: 42 },
    collection: { id: "c1", slug: "web", name: "Webb" },
    document: { id: "d1", title: "Bygglov", url: "https://kommun.se/bygglov" },
    chunk: { id: "ch1", section: "Ansökan" },
    crawl_history: [{ status: "ok" }, { status: "ok" }],
  };

  it("renders the provenance chain origin-first with per-level fields", () => {
    const doc = docWith("lineage");
    const host: Parameters<typeof attachLineageGraphApp>[0] = {};
    attachLineageGraphApp(host, doc);
    host.ontoolresult!({ structuredContent: payload });

    const levels = Array.from(doc.querySelectorAll(".lineage__level")).map((n) =>
      n.getAttribute("data-level"),
    );
    expect(levels).toEqual(["source", "last_crawl_run", "collection", "document", "chunk"]);
    expect(doc.querySelector('[data-level="document"]')?.textContent).toContain("Bygglov");
    // crawl_history count rides on the crawl-run card.
    expect(doc.querySelector('[data-level="last_crawl_run"]')?.textContent).toContain("2 fetches");
  });

  it("renders the not-found state", () => {
    const doc = docWith("lineage");
    const host: Parameters<typeof attachLineageGraphApp>[0] = {
      getHostContext: () => ({ locale: "sv" }),
    };
    attachLineageGraphApp(host, doc);
    host.ontoolresult!({ structuredContent: { found: false } });
    expect(doc.querySelector(".app__waiting")?.textContent).toBe("Inget ursprung hittades.");
  });
});

describe("citations-panel view glue", () => {
  const payload = {
    citations: [
      {
        n: 1,
        title: "Byggnadsnämndens taxa",
        source_url: "https://kommun.se/taxa",
        section: "Avgifter",
        authority_tier: "approved",
      },
      { n: 2, title: "Intern anteckning", source_url: null },
    ],
    groundedness: { score: 0.92 },
  };

  it("renders one card per citation and the groundedness verdict", () => {
    const doc = docWith("citations");
    const openLink = vi.fn();
    const host: CitationsPanelHost = { openLink };
    attachCitationsPanelApp(host, doc);
    host.ontoolresult!({ structuredContent: payload });

    const cards = doc.querySelectorAll<HTMLButtonElement>(".cit__card");
    expect(cards).toHaveLength(2);
    expect(doc.querySelector(".cit__grounded")?.textContent).toBe("Groundedness 92%");
    expect(doc.querySelector(".cit__meta")?.textContent).toBe("Avgifter · approved");

    cards[0]!.click();
    expect(openLink).toHaveBeenCalledWith({ url: "https://kommun.se/taxa" });
    // A citation without a URL is not clickable.
    expect(cards[1]!.disabled).toBe(true);
  });

  it("renders the empty state and localizes the count", () => {
    const doc = docWith("citations");
    const host: CitationsPanelHost = { getHostContext: () => ({ locale: "sv-SE" }) };
    attachCitationsPanelApp(host, doc);
    host.ontoolresult!({ structuredContent: { citations: [] } });
    expect(doc.querySelector(".app__waiting")?.textContent).toBe("Inga källor.");

    host.ontoolresult!({ structuredContent: payload });
    expect(doc.querySelector(".cit__count")?.textContent).toBe("2 källor");
  });
});

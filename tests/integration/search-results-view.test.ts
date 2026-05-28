/**
 * View-side glue for the search-results MCP App. `attachSearchResults`
 * (src/mcp-apps/search-results/view.ts) renders a tool result's
 * `structuredContent.hits` as cards and opens a hit's source through the host
 * (`app.openLink`) on click. Unit-tested against a fake host + jsdom document
 * — deterministic, no SDK, no browser.
 */
import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";

import { attachSearchResults, cardsFrom } from "@/mcp-apps/search-results/view";
import type { SearchHostApp } from "@/mcp-apps/search-results/view";

const HITS = [
  { title: "Opening hours", uri: "https://x.example/hours", score: 0.91, snippet: "Mon–Fri 8–17" },
  { title: "Contact", uri: "https://x.example/contact", score: 0.42, snippet: "Phone + email" },
];

function setup() {
  const doc = new JSDOM(`<!doctype html><body><div id="results"></div></body>`).window.document;
  const openLink = vi.fn().mockResolvedValue({});
  const host: SearchHostApp = { openLink };
  attachSearchResults(host, doc);
  return { doc, host, openLink, cards: () => doc.querySelectorAll(".result-card") };
}

describe("search-results view glue (attachSearchResults)", () => {
  it("renders one card per structuredContent hit", () => {
    const { host, cards, doc } = setup();
    host.ontoolresult!({ structuredContent: { query: "hours", hits: HITS } });

    expect(cards()).toHaveLength(2);
    expect(doc.querySelector(".result-title")?.textContent).toBe("Opening hours");
    expect(doc.querySelector(".result-snippet")?.textContent).toBe("Mon–Fri 8–17");
  });

  it("opens a hit's source via the host when a card is clicked", () => {
    const { host, openLink, doc } = setup();
    host.ontoolresult!({ structuredContent: { hits: HITS } });

    (doc.querySelector(".result-card") as HTMLButtonElement).click();
    expect(openLink).toHaveBeenCalledWith({ url: "https://x.example/hours" });
  });

  it("shows an empty state when there are no hits", () => {
    const { host, doc, cards } = setup();
    host.ontoolresult!({ structuredContent: { query: "nothing", hits: [] } });

    expect(cards()).toHaveLength(0);
    expect(doc.getElementById("empty")?.textContent).toBe("No results.");
  });

  it("localizes the empty state from the host locale", () => {
    const doc = new JSDOM(`<!doctype html><body><div id="results"></div></body>`).window.document;
    const host: SearchHostApp = {
      openLink: vi.fn().mockResolvedValue({}),
      getHostContext: () => ({ locale: "sv-SE" }),
    };
    attachSearchResults(host, doc);
    host.ontoolresult!({ structuredContent: { hits: [] } });
    expect(doc.getElementById("empty")?.textContent).toBe("Inga resultat.");
  });

  it("re-renders (clears prior cards) on a new tool result", () => {
    const { host, cards } = setup();
    host.ontoolresult!({ structuredContent: { hits: HITS } });
    host.ontoolresult!({ structuredContent: { hits: [HITS[0]] } });
    expect(cards()).toHaveLength(1);
  });

  it("cardsFrom keeps valid hits and drops malformed ones", () => {
    expect(cardsFrom({ hits: HITS })).toHaveLength(2);
    expect(cardsFrom({ hits: [{ title: "no uri" }, { uri: "no title" }] })).toHaveLength(0);
    expect(cardsFrom(undefined)).toHaveLength(0);
    expect(cardsFrom({ hits: "nope" })).toHaveLength(0);
  });
});

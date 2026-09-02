/**
 * View-side glue for the dataportal-browser MCP App. `attachDataportalBrowserApp`
 * (src/mcp-apps/dataportal-browser/view.ts) renders search_dataportal's
 * `structuredContent` as result cards + facet sidebar and RE-INVOKES the tool
 * (stamped `tool_name`, reproduced `applied` filters) on facet clicks and page
 * turns. Unit-tested against a fake host + jsdom.
 */
import { describe, expect, it, vi } from "vitest";
import { JSDOM } from "jsdom";

import {
  attachDataportalBrowserApp,
  SEARCH_DATAPORTAL_TOOL_NAME,
} from "@/mcp-apps/dataportal-browser/view";
import type { DataportalBrowserHost } from "@/mcp-apps/dataportal-browser/view";

function payload(over: Record<string, unknown> = {}) {
  return {
    tool_name: "search_dataportal",
    total: 42,
    offset: 0,
    limit: 10,
    has_more: true,
    results: [
      {
        title: "Luftkvalitet Sundsvall",
        description: "Mätdata för luftkvalitet.",
        publisher: "Sundsvalls kommun",
        formats: ["text/csv"],
        dataportal_url: "https://www.dataportal.se/datasets/1_2",
      },
      {
        title: "Badplatser",
        publisher: "Sundsvalls kommun",
        dataportal_url: "https://www.dataportal.se/datasets/1_3",
      },
    ],
    facets: {
      format: {
        values: [
          { value: "text/csv", count: 12 },
          { value: "application/json", count: 7 },
        ],
        total_values: 2,
      },
      publisher: {
        values: [
          {
            value: "http://dataportal.se/organisation/SE2120002411",
            label: "Sundsvalls kommun",
            count: 30,
          },
        ],
        total_values: 1,
      },
    },
    applied: { query: "luft" },
    ...over,
  };
}

function setup(over: Partial<DataportalBrowserHost> = {}) {
  const doc = new JSDOM(
    `<!doctype html><body><main id="dataportal"><p class="dp__waiting">…</p></main></body>`,
  ).window.document;
  const callServerTool = vi.fn().mockResolvedValue({
    structuredContent: payload({ offset: 10, applied: { query: "luft" } }),
  });
  const openLink = vi.fn();
  const host: DataportalBrowserHost = { callServerTool, openLink, ...over };
  attachDataportalBrowserApp(host, doc);
  return { doc, host, callServerTool, openLink };
}

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("dataportal-browser view glue", () => {
  it("renders result cards, hit count, and facet sidebar", () => {
    const { host, doc } = setup();
    host.ontoolresult!({ structuredContent: payload() });

    expect(doc.querySelectorAll(".dp__card")).toHaveLength(2);
    expect(doc.querySelector(".dp__title")?.textContent).toBe("Luftkvalitet Sundsvall");
    expect(doc.querySelector(".dp__count")?.textContent).toBe("42 hits");
    const facetLabels = Array.from(doc.querySelectorAll(".dp__facet-label")).map(
      (n) => n.textContent,
    );
    expect(facetLabels).toContain("text/csv");
    // Publisher facet uses the resolved label, not the URI.
    expect(facetLabels).toContain("Sundsvalls kommun");
  });

  it("opens the portal page when a card is clicked", () => {
    const { host, doc, openLink } = setup();
    host.ontoolresult!({ structuredContent: payload() });
    (doc.querySelector(".dp__card") as HTMLButtonElement).click();
    expect(openLink).toHaveBeenCalledWith({ url: "https://www.dataportal.se/datasets/1_2" });
  });

  it("re-invokes with the facet value merged into the applied filters on a facet click", () => {
    const { host, doc, callServerTool } = setup();
    host.ontoolresult!({ structuredContent: payload() });

    (doc.querySelector('.dp__facet-value[data-facet="format"]') as HTMLButtonElement).click();
    expect(callServerTool).toHaveBeenCalledWith({
      name: "search_dataportal",
      arguments: {
        include_facets: true,
        query: "luft",
        formats: ["text/csv"],
        offset: 0,
        limit: 10,
      },
    });
  });

  it("removes an active facet value on a second click", () => {
    const { host, doc, callServerTool } = setup();
    host.ontoolresult!({
      structuredContent: payload({ applied: { query: "luft", formats: ["text/csv"] } }),
    });

    const btn = doc.querySelector('.dp__facet-value[data-facet="format"]') as HTMLButtonElement;
    expect(btn.getAttribute("aria-pressed")).toBe("true");
    btn.click();
    const args = callServerTool.mock.calls[0]![0].arguments;
    expect(args.formats).toBeUndefined();
    expect(args.query).toBe("luft");
  });

  it("pages forward with offset + limit and renders the new page", async () => {
    const { host, doc, callServerTool } = setup();
    host.ontoolresult!({ structuredContent: payload() });

    (doc.getElementById("dp-next") as HTMLButtonElement).click();
    expect(callServerTool).toHaveBeenCalledWith({
      name: "search_dataportal",
      arguments: { include_facets: true, query: "luft", offset: 10, limit: 10 },
    });
    await flush();
    expect(doc.querySelector(".dp__pager")?.textContent).toContain("11–12 of 42");
  });

  it("clears every filter via the clear button", () => {
    const { host, doc, callServerTool } = setup();
    host.ontoolresult!({ structuredContent: payload() });
    (doc.getElementById("dp-clear") as HTMLButtonElement).click();
    expect(callServerTool).toHaveBeenCalledWith({
      name: "search_dataportal",
      arguments: { include_facets: true, offset: 0, limit: 10 },
    });
  });

  it("falls back to the default tool name when tool_name is missing", () => {
    const { host, doc, callServerTool } = setup();
    host.ontoolresult!({ structuredContent: payload({ tool_name: undefined }) });
    (doc.getElementById("dp-next") as HTMLButtonElement).click();
    expect(callServerTool.mock.calls[0]![0].name).toBe(SEARCH_DATAPORTAL_TOOL_NAME);
  });

  it("shows an error line when the re-invocation fails, keeping the old page", async () => {
    const { host, doc } = setup({
      callServerTool: vi.fn().mockRejectedValue(new Error("boom")),
    });
    host.ontoolresult!({ structuredContent: payload() });
    (doc.getElementById("dp-next") as HTMLButtonElement).click();
    await flush();
    expect(doc.querySelector(".dp__error")).not.toBeNull();
    expect(doc.querySelectorAll(".dp__card")).toHaveLength(2);
  });

  it("localizes chrome from the host locale", () => {
    const { host, doc } = setup({ getHostContext: () => ({ locale: "sv-SE" }) });
    host.ontoolresult!({ structuredContent: payload() });
    expect(doc.querySelector(".dp__count")?.textContent).toBe("42 träffar");
    expect(doc.querySelector(".dp__facets-title")?.textContent).toBe("Filter");
    const facetTitles = Array.from(doc.querySelectorAll(".dp__facet-title")).map(
      (n) => n.textContent,
    );
    expect(facetTitles).toContain("Utgivare");
  });
});

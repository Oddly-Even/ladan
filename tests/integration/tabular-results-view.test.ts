/**
 * View-side glue for the tabular-results MCP App. `attachTabularResultsApp`
 * (src/mcp-apps/tabular-results/view.ts) renders a query tool result's
 * `structuredContent` (view: "query") as a sortable grid with client-side
 * pagination, truncation/coverage banners, and an EXPLAIN plan rendering.
 * Unit-tested against a fake host + jsdom — deterministic, no SDK, no browser.
 */
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";

import { attachTabularResultsApp, PAGE_SIZE } from "@/mcp-apps/tabular-results/view";
import type { TabularResultsHost } from "@/mcp-apps/tabular-results/view";

function queryContent(over: Record<string, unknown> = {}) {
  return {
    view: "query",
    columns: ["kommun", "varde"],
    rows: [
      ["Uppsala", 42],
      ["Alingsås", 7],
      ["Borås", null],
    ],
    returned_rows: 3,
    truncated: false,
    row_limit: 500,
    parsed_rows: 3,
    rejected_rows: 0,
    ...over,
  };
}

function setup(over: Partial<TabularResultsHost> = {}) {
  const doc = new JSDOM(
    `<!doctype html><body><main id="tabular-results"><p class="tab-results__waiting">…</p></main></body>`,
  ).window.document;
  const host: TabularResultsHost = { ...over };
  attachTabularResultsApp(host, doc);
  return {
    doc,
    host,
    cellsOfColumn: (col: number) =>
      Array.from(doc.querySelectorAll(`.tab-results__table tbody tr`)).map(
        (tr) => tr.children[col]?.textContent,
      ),
  };
}

describe("tabular-results view glue (attachTabularResultsApp)", () => {
  it("renders a header per column and a row per data row", () => {
    const { host, doc } = setup();
    host.ontoolresult!({ structuredContent: queryContent() });

    const headers = doc.querySelectorAll(".tab-results__sort");
    expect(Array.from(headers).map((h) => h.textContent)).toEqual(["kommun", "varde"]);
    expect(doc.querySelectorAll(".tab-results__table tbody tr")).toHaveLength(3);
    expect(doc.querySelector(".tab-results__count")?.textContent).toBe("3 rows");
  });

  it("renders null cells as a muted dash and right-aligns numeric columns", () => {
    const { host, doc } = setup();
    host.ontoolresult!({ structuredContent: queryContent() });

    expect(doc.querySelectorAll("td[data-null]")).toHaveLength(1);
    // varde is numeric in every non-null cell → numeric alignment.
    expect(doc.querySelectorAll("td[data-num]").length).toBeGreaterThan(0);
  });

  it("sorts by a clicked column (numeric-aware) and flips direction on re-click", () => {
    const { host, doc, cellsOfColumn } = setup();
    host.ontoolresult!({ structuredContent: queryContent() });

    const vardeHeader = doc.querySelectorAll(
      ".tab-results__sort",
    )[1] as unknown as HTMLButtonElement;
    vardeHeader.click();
    // Ascending numeric; null sorts last.
    expect(cellsOfColumn(1)).toEqual(["7", "42", "–"]);

    (doc.querySelectorAll(".tab-results__sort")[1] as unknown as HTMLButtonElement).click();
    expect(cellsOfColumn(1)).toEqual(["42", "7", "–"]);
  });

  it("paginates past PAGE_SIZE rows and wires prev/next", () => {
    const rows = Array.from({ length: PAGE_SIZE + 10 }, (_, i) => [`row-${i}`, i]);
    const { host, doc } = setup();
    host.ontoolresult!({
      structuredContent: queryContent({ rows, returned_rows: rows.length, parsed_rows: 500 }),
    });

    expect(doc.querySelectorAll(".tab-results__table tbody tr")).toHaveLength(PAGE_SIZE);
    expect(doc.querySelector(".tab-results__pager")?.textContent).toContain("Page 1 of 2");

    (doc.getElementById("tab-results-next") as HTMLButtonElement).click();
    expect(doc.querySelectorAll(".tab-results__table tbody tr")).toHaveLength(10);
    expect(doc.querySelector(".tab-results__pager")?.textContent).toContain("Page 2 of 2");
    expect((doc.getElementById("tab-results-next") as HTMLButtonElement).disabled).toBe(true);

    (doc.getElementById("tab-results-prev") as HTMLButtonElement).click();
    expect(doc.querySelector(".tab-results__pager")?.textContent).toContain("Page 1 of 2");
  });

  it("shows the truncation banner when the SQL result was row-capped", () => {
    const { host, doc } = setup();
    host.ontoolresult!({
      structuredContent: queryContent({ truncated: true, returned_rows: 500 }),
    });
    expect(doc.querySelector(".tab-results__banner")?.textContent).toContain(
      "Showing the first 500 rows",
    );
  });

  it("shows the coverage banner when rejected_rows > 0", () => {
    const { host, doc } = setup();
    host.ontoolresult!({ structuredContent: queryContent({ rejected_rows: 3 }) });
    expect(doc.querySelector(".tab-results__banner")?.textContent).toContain(
      "3 rows could not be parsed",
    );
  });

  it("renders an empty state for a zero-row result", () => {
    const { host, doc } = setup();
    host.ontoolresult!({ structuredContent: queryContent({ rows: [], returned_rows: 0 }) });
    expect(doc.querySelector(".tab-results__empty")?.textContent).toBe("No rows.");
    expect(doc.querySelector(".tab-results__table")).toBeNull();
  });

  it("renders an EXPLAIN payload as the plan text", () => {
    const { host, doc } = setup();
    host.ontoolresult!({
      structuredContent: { view: "query", explain: "SEQ_SCAN t", parsed_rows: 3, rejected_rows: 0 },
    });
    expect(doc.querySelector(".tab-results__plan")?.textContent).toBe("SEQ_SCAN t");
  });

  it("ignores structuredContent without a known view and keeps waiting", () => {
    const { host, doc } = setup();
    host.ontoolresult!({ structuredContent: { some: "thing" } });
    expect(doc.querySelector(".tab-results__waiting")).not.toBeNull();
  });

  it("renders the inspect view: schema table with profile chips and sample rows", () => {
    const { host, doc } = setup();
    host.ontoolresult!({
      structuredContent: {
        view: "inspect",
        name: "kpi.csv",
        kind: "csv",
        sheet: {
          name: "Sheet1",
          columns: [
            {
              name: "kommun",
              type: "VARCHAR",
              profile: { distinctCount: 3, values: ["Ale", "Borås"] },
            },
            { name: "varde", type: "BIGINT", profile: { distinctCount: 42, min: "1", max: "99" } },
          ],
          row_count: 1200,
          rejected_rows: 3,
          sample_rows: [{ kommun: "Ale", varde: 42 }],
        },
        available_sheets: ["Sheet1"],
        query_alias: "t",
      },
    });

    expect(doc.querySelector(".tab-results__title")?.textContent).toBe("kpi.csv");
    expect(doc.querySelector(".tab-results__badge")?.textContent).toBe("csv");
    const chips = Array.from(doc.querySelectorAll(".tab-results__chip")).map((n) => n.textContent);
    expect(chips).toContain("Ale");
    expect(chips).toContain("1 – 99");
    expect(doc.querySelector(".tab-results__banner")?.textContent).toContain("3 rows");
    expect(doc.querySelector(".tab-results__section-title")?.textContent).toBe("Sample rows");
  });

  it("renders the checks view: pass/fail list with the failing value", () => {
    const { host, doc } = setup();
    host.ontoolresult!({
      structuredContent: {
        view: "checks",
        checks: [
          { name: "no nulls", passed: true },
          { name: "key unique", passed: false, value: 12 },
        ],
        passed: 1,
        failed: 1,
        all_passed: false,
      },
    });

    expect(doc.querySelector(".tab-results__section-title")?.textContent).toBe(
      "1 of 2 checks passed",
    );
    const checks = doc.querySelectorAll(".tab-results__check");
    expect(checks).toHaveLength(2);
    expect(checks[0]!.getAttribute("data-passed")).toBe("true");
    expect(checks[1]!.getAttribute("data-passed")).toBe("false");
    expect(checks[1]!.textContent).toContain("value: 12");
  });

  it("localizes chrome strings from the host locale", () => {
    const { host, doc } = setup({ getHostContext: () => ({ locale: "sv-SE" }) });
    host.ontoolresult!({
      structuredContent: queryContent({ truncated: true, rejected_rows: 2 }),
    });
    expect(doc.querySelector(".tab-results__count")?.textContent).toBe("3 rader");
    const banners = Array.from(doc.querySelectorAll(".tab-results__banner")).map(
      (b) => b.textContent,
    );
    expect(banners[0]).toContain("Visar de första 500 raderna");
    expect(banners[1]).toContain("2 rader kunde inte tolkas");
  });

  it("offers a table↔chart toggle for a chartable result and renders the chart", () => {
    const { host, doc } = setup();
    host.ontoolresult!({ structuredContent: queryContent() });

    const chartBtn = doc.getElementById("tab-results-mode-chart") as HTMLButtonElement | null;
    expect(chartBtn).not.toBeNull();
    chartBtn!.click();

    expect(doc.querySelector(".tab-results__chart svg")).not.toBeNull();
    // Category labels (kommun strings) → bar chart.
    expect(doc.querySelectorAll(".chart__bar").length).toBeGreaterThan(0);

    (doc.getElementById("tab-results-mode-table") as HTMLButtonElement).click();
    expect(doc.querySelector(".tab-results__table")).not.toBeNull();
  });

  it("picks a line chart when the label column is numeric (e.g. year series)", () => {
    const { host, doc } = setup();
    host.ontoolresult!({
      structuredContent: queryContent({
        columns: ["year", "value"],
        rows: [
          ["2022", "10"],
          ["2023", "12"],
          ["2024", "15"],
        ],
      }),
    });
    (doc.getElementById("tab-results-mode-chart") as HTMLButtonElement).click();
    expect(doc.querySelectorAll(".chart__line")).toHaveLength(1);
  });

  it("offers no toggle when the result has no numeric column or too many rows", () => {
    const { host, doc } = setup();
    host.ontoolresult!({
      structuredContent: queryContent({
        columns: ["a", "b"],
        rows: [
          ["x", "y"],
          ["z", "w"],
        ],
      }),
    });
    expect(doc.getElementById("tab-results-mode-chart")).toBeNull();

    const many = Array.from({ length: 101 }, (_, i) => [`r${i}`, String(i)]);
    host.ontoolresult!({ structuredContent: queryContent({ rows: many }) });
    expect(doc.getElementById("tab-results-mode-chart")).toBeNull();
  });

  it("resets to table mode when a new result arrives", () => {
    const { host, doc } = setup();
    host.ontoolresult!({ structuredContent: queryContent() });
    (doc.getElementById("tab-results-mode-chart") as HTMLButtonElement).click();
    expect(doc.querySelector(".tab-results__chart")).not.toBeNull();

    host.ontoolresult!({ structuredContent: queryContent() });
    expect(doc.querySelector(".tab-results__table")).not.toBeNull();
  });

  it("localizes the toggle labels", () => {
    const { host, doc } = setup({ getHostContext: () => ({ locale: "sv-SE" }) });
    host.ontoolresult!({ structuredContent: queryContent() });
    expect(doc.getElementById("tab-results-mode-table")?.textContent).toBe("Tabell");
    expect(doc.getElementById("tab-results-mode-chart")?.textContent).toBe("Diagram");
  });

  it("renders replayed display data at attach time (host replay)", () => {
    const doc = new JSDOM(`<!doctype html><body><main id="tabular-results"></main></body>`).window
      .document;
    const host: TabularResultsHost = {
      getDisplayData: () => ({ structuredContent: queryContent() }),
    };
    attachTabularResultsApp(host, doc);
    expect(doc.querySelectorAll(".tab-results__table tbody tr")).toHaveLength(3);
  });
});

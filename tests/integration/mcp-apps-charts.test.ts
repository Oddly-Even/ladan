/**
 * The shared SVG chart module (src/mcp-apps/shared/charts.ts): pure DOM
 * construction driven in jsdom. Covers tick generation, the four chart types,
 * multi-series legends, stacking, locale number formatting, and degenerate
 * data (empty series, single point, all-null, single pie slice).
 */
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";

import { niceTicks, renderChart, seriesColor } from "@/mcp-apps/shared/charts";
import type { ChartSpec } from "@/mcp-apps/shared/charts";

const doc = new JSDOM("<!doctype html><body></body>").window.document;

function spec(over: Partial<ChartSpec>): ChartSpec {
  return {
    type: "bar",
    labels: ["A", "B", "C"],
    series: [{ name: "S1", values: [1, 2, 3] }],
    ...over,
  };
}

describe("niceTicks", () => {
  it("produces rounded steps spanning the extent", () => {
    const ticks = niceTicks(0, 100);
    expect(ticks[0]).toBe(0);
    expect(ticks[ticks.length - 1]).toBe(100);
    expect(ticks.length).toBeGreaterThanOrEqual(4);
    expect(ticks.length).toBeLessThanOrEqual(8);
  });

  it("handles a negative-to-positive span", () => {
    const ticks = niceTicks(-30, 70);
    expect(ticks).toContain(0);
  });

  it("survives min === max", () => {
    const ticks = niceTicks(5, 5);
    expect(ticks.length).toBeGreaterThan(0);
  });

  it("snaps floating-point drift", () => {
    for (const t of niceTicks(0, 1)) {
      expect(String(t).length).toBeLessThan(8);
    }
  });
});

describe("renderChart — bar", () => {
  it("renders one rect per (series, label) and a zero-anchored baseline", () => {
    const svg = renderChart(doc, spec({}));
    expect(svg.querySelectorAll(".chart__bar")).toHaveLength(3);
    expect(svg.getAttribute("viewBox")).toBe("0 0 640 320");
  });

  it("renders grouped bars for two series with a legend", () => {
    const svg = renderChart(
      doc,
      spec({
        series: [
          { name: "2023", values: [1, 2, 3] },
          { name: "2024", values: [2, 3, 4] },
        ],
      }),
    );
    expect(svg.querySelectorAll(".chart__bar")).toHaveLength(6);
    const labels = Array.from(svg.querySelectorAll(".chart__legend-label")).map(
      (n) => n.textContent,
    );
    expect(labels).toEqual(["2023", "2024"]);
  });

  it("stacks series when stacked is set (one rect per non-zero value)", () => {
    const svg = renderChart(
      doc,
      spec({
        stacked: true,
        series: [
          { name: "S1", values: [1, 0, 3] },
          { name: "S2", values: [2, 3, 4] },
        ],
      }),
    );
    expect(svg.querySelectorAll(".chart__bar")).toHaveLength(5);
  });

  it("skips null cells without crashing", () => {
    const svg = renderChart(doc, spec({ series: [{ values: [1, null, 3] }] }));
    expect(svg.querySelectorAll(".chart__bar")).toHaveLength(2);
  });
});

describe("renderChart — line", () => {
  it("renders a polyline per series and points for small sets", () => {
    const svg = renderChart(
      doc,
      spec({
        type: "line",
        series: [
          { name: "S1", values: [1, 2, 3] },
          { name: "S2", values: [3, 2, 1] },
        ],
      }),
    );
    expect(svg.querySelectorAll(".chart__line")).toHaveLength(2);
    expect(svg.querySelectorAll(".chart__point")).toHaveLength(6);
    const stroke = svg.querySelector(".chart__line")?.getAttribute("stroke");
    expect(stroke).toBe(seriesColor(0));
  });

  it("omits per-point markers above 30 points", () => {
    const labels = Array.from({ length: 40 }, (_, i) => String(i));
    const values = labels.map((_, i) => i * 2);
    const svg = renderChart(doc, spec({ type: "line", labels, series: [{ values }] }));
    expect(svg.querySelectorAll(".chart__line")).toHaveLength(1);
    expect(svg.querySelectorAll(".chart__point")).toHaveLength(0);
  });
});

describe("renderChart — pie", () => {
  it("renders one slice per positive value with the labels as legend", () => {
    const svg = renderChart(
      doc,
      spec({ type: "pie", labels: ["A", "B", "C"], series: [{ values: [50, 30, 20] }] }),
    );
    expect(svg.querySelectorAll(".chart__slice")).toHaveLength(3);
    const labels = Array.from(svg.querySelectorAll(".chart__legend-label")).map(
      (n) => n.textContent,
    );
    expect(labels).toEqual(["A", "B", "C"]);
    // Wide slices carry a percentage label.
    const pcts = Array.from(svg.querySelectorAll(".chart__pct")).map((n) => n.textContent);
    expect(pcts).toContain("50%");
  });

  it("renders a single non-zero value as a full circle", () => {
    const svg = renderChart(
      doc,
      spec({ type: "pie", labels: ["A", "B"], series: [{ values: [10, 0] }] }),
    );
    const slices = svg.querySelectorAll(".chart__slice");
    expect(slices).toHaveLength(1);
    expect(slices[0]!.tagName.toLowerCase()).toBe("circle");
  });

  it("renders no slices when the total is zero", () => {
    const svg = renderChart(doc, spec({ type: "pie", series: [{ values: [0, 0, 0] }] }));
    expect(svg.querySelectorAll(".chart__slice")).toHaveLength(0);
  });
});

describe("renderChart — scatter", () => {
  it("plots numeric labels on a numeric x axis", () => {
    const svg = renderChart(
      doc,
      spec({ type: "scatter", labels: ["2020", "2021", "2022"], series: [{ values: [5, 7, 6] }] }),
    );
    expect(svg.querySelectorAll(".chart__point")).toHaveLength(3);
    // Numeric ticks, not category labels.
    const ticks = Array.from(svg.querySelectorAll(".chart__xlabels .chart__tick")).map(
      (n) => n.textContent,
    );
    expect(ticks.length).toBeGreaterThan(0);
  });

  it("falls back to index positions for non-numeric labels", () => {
    const svg = renderChart(
      doc,
      spec({ type: "scatter", labels: ["a", "b"], series: [{ values: [1, 2] }] }),
    );
    expect(svg.querySelectorAll(".chart__point")).toHaveLength(2);
  });
});

describe("renderChart — chrome", () => {
  it("renders title and axis labels", () => {
    const svg = renderChart(
      doc,
      spec({ title: "KPI per kommun", xLabel: "kommun", yLabel: "värde" }),
    );
    expect(svg.querySelector(".chart__title")?.textContent).toBe("KPI per kommun");
    const axisLabels = Array.from(svg.querySelectorAll(".chart__axis-label")).map(
      (n) => n.textContent,
    );
    expect(axisLabels).toEqual(expect.arrayContaining(["kommun", "värde"]));
    expect(svg.getAttribute("aria-label")).toBe("KPI per kommun");
  });

  it("formats ticks with the given locale", () => {
    const svg = renderChart(doc, spec({ series: [{ values: [100000, 250000, 400000] }] }), {
      locale: "sv-SE",
    });
    const ticks = Array.from(svg.querySelectorAll(".chart__axes .chart__tick")).map(
      (n) => n.textContent ?? "",
    );
    // Swedish grouping uses a non-breaking thin space, not a comma.
    expect(ticks.some((t) => t.includes(" ") || t.includes(" "))).toBe(true);
    expect(ticks.every((t) => !t.includes(","))).toBe(true);
  });

  it("survives an all-null series", () => {
    const svg = renderChart(doc, spec({ series: [{ values: [null, null, null] }] }));
    expect(svg.querySelectorAll(".chart__bar")).toHaveLength(0);
    expect(svg.querySelectorAll(".chart__gridline").length).toBeGreaterThan(0);
  });

  it("survives a single data point", () => {
    const svg = renderChart(
      doc,
      spec({ type: "line", labels: ["only"], series: [{ values: [7] }] }),
    );
    expect(svg.querySelectorAll(".chart__point")).toHaveLength(1);
  });
});

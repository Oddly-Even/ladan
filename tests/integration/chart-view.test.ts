/**
 * View-side glue for the chart MCP App. `attachChartApp`
 * (src/mcp-apps/chart/view.ts) maps the create_chart tool's wire spec
 * (snake_case) to the shared chart module and renders it. Unit-tested against
 * a fake host + jsdom — deterministic, no SDK, no browser.
 */
import { describe, expect, it } from "vitest";
import { JSDOM } from "jsdom";

import { attachChartApp, toChartSpec } from "@/mcp-apps/chart/view";
import type { ChartAppHost } from "@/mcp-apps/chart/view";

const WIRE_SPEC = {
  type: "bar",
  title: "Ärenden per kanal",
  x_label: "kanal",
  y_label: "antal",
  labels: ["Telefon", "E-post"],
  series: [{ name: "2024", values: [120, 80] }],
};

function setup(over: Partial<ChartAppHost> = {}) {
  const doc = new JSDOM(
    `<!doctype html><body><main id="chart"><p class="chart-app__waiting">…</p></main></body>`,
  ).window.document;
  const host: ChartAppHost = { ...over };
  attachChartApp(host, doc);
  return { doc, host };
}

describe("toChartSpec — wire spec mapping", () => {
  it("maps snake_case axis labels to the chart module's camelCase", () => {
    const spec = toChartSpec(WIRE_SPEC);
    expect(spec).toMatchObject({
      type: "bar",
      title: "Ärenden per kanal",
      xLabel: "kanal",
      yLabel: "antal",
    });
  });

  it("coerces non-finite values to null and rejects malformed specs", () => {
    const spec = toChartSpec({
      ...WIRE_SPEC,
      series: [{ values: [1, "x"] }],
    });
    expect(spec?.series[0]?.values).toEqual([1, null]);

    expect(toChartSpec(undefined)).toBeUndefined();
    expect(toChartSpec({ type: "sankey", labels: ["a"], series: [] })).toBeUndefined();
    expect(toChartSpec({ type: "bar", labels: [], series: [] })).toBeUndefined();
  });
});

describe("chart view glue (attachChartApp)", () => {
  it("renders the waiting state until a result arrives", () => {
    const { doc } = setup();
    expect(doc.querySelector(".chart-app__waiting")?.textContent).toBe("Waiting for data…");
  });

  it("renders an SVG chart from a tool result", () => {
    const { host, doc } = setup();
    host.ontoolresult!({ structuredContent: WIRE_SPEC });
    expect(doc.querySelector("#chart svg.chart")).not.toBeNull();
    expect(doc.querySelectorAll(".chart__bar")).toHaveLength(2);
    expect(doc.querySelector(".chart__title")?.textContent).toBe("Ärenden per kanal");
  });

  it("keeps the previous chart when a malformed result arrives", () => {
    const { host, doc } = setup();
    host.ontoolresult!({ structuredContent: WIRE_SPEC });
    host.ontoolresult!({ structuredContent: { nonsense: true } });
    expect(doc.querySelector("#chart svg.chart")).not.toBeNull();
  });

  it("localizes the waiting state and renders replayed display data", () => {
    const { doc } = setup({ getHostContext: () => ({ locale: "sv-SE" }) });
    expect(doc.querySelector(".chart-app__waiting")?.textContent).toBe("Inväntar data…");

    const replayDoc = new JSDOM(`<!doctype html><body><main id="chart"></main></body>`).window
      .document;
    const host: ChartAppHost = { getDisplayData: () => ({ structuredContent: WIRE_SPEC }) };
    attachChartApp(host, replayDoc);
    expect(replayDoc.querySelector("#chart svg.chart")).not.toBeNull();
  });
});

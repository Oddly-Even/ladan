/**
 * Pure DOM glue for the chart MCP App view — free of the
 * `@modelcontextprotocol/ext-apps` SDK and browser globals at module load so it
 * can be unit-tested in jsdom. `entry.ts` wires a real `App` to it.
 *
 * Renders the `create_chart` tool's `structuredContent` (the validated chart
 * spec, snake_case wire keys) with the shared SVG chart module.
 */
import { renderChart, type ChartSpec, type ChartType } from "../shared/charts";

const CHART_TYPES: ReadonlySet<string> = new Set(["bar", "line", "pie", "scatter"]);

type WireSpec = {
  type?: string;
  title?: string;
  x_label?: string;
  y_label?: string;
  labels?: unknown[];
  series?: Array<{ name?: unknown; values?: unknown[] }>;
  stacked?: boolean;
};

/** Minimal app-bridge surface this view needs. Mirrors tabular-results/view. */
export type ChartAppHost = {
  ontoolresult?: (params: { structuredContent?: unknown }) => void;
  getDisplayData?: () => { structuredContent?: unknown } | undefined;
  getHostContext?: () => { locale?: string } | undefined;
};

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function chrome(locale: string | undefined) {
  const sv = locale?.toLowerCase().startsWith("sv");
  return { waiting: sv ? "Inväntar data…" : "Waiting for data…" };
}

/** Server-validated wire spec → chart-module spec, or undefined if malformed. */
export function toChartSpec(structuredContent: unknown): ChartSpec | undefined {
  const sc = structuredContent as WireSpec | undefined;
  if (!sc || typeof sc !== "object") return undefined;
  if (typeof sc.type !== "string" || !CHART_TYPES.has(sc.type)) return undefined;
  if (!Array.isArray(sc.labels) || !Array.isArray(sc.series)) return undefined;
  const labels = sc.labels.map((l) => String(l));
  const series = sc.series
    .filter((s) => s && Array.isArray(s.values))
    .map((s) => ({
      ...(typeof s.name === "string" ? { name: s.name } : {}),
      values: s.values!.map((v) => (typeof v === "number" && Number.isFinite(v) ? v : null)),
    }));
  if (labels.length === 0 || series.length === 0) return undefined;
  return {
    type: sc.type as ChartType,
    labels,
    series,
    ...(typeof sc.title === "string" ? { title: sc.title } : {}),
    ...(typeof sc.x_label === "string" ? { xLabel: sc.x_label } : {}),
    ...(typeof sc.y_label === "string" ? { yLabel: sc.y_label } : {}),
    ...(sc.stacked === true ? { stacked: true } : {}),
  };
}

export function attachChartApp(host: ChartAppHost, doc: Document): void {
  const localeOf = () => host.getHostContext?.()?.locale;
  let current: ChartSpec | undefined;

  const render = (): void => {
    const root = doc.getElementById("chart");
    if (!root) return;
    if (!current) {
      const c = chrome(localeOf());
      root.innerHTML = `<p class="chart-app__waiting">${escapeHtml(c.waiting)}</p>`;
      return;
    }
    root.innerHTML = "";
    root.appendChild(renderChart(doc, current, { locale: localeOf() ?? "en" }));
  };

  const accept = (structuredContent: unknown): void => {
    const spec = toChartSpec(structuredContent);
    if (!spec) return;
    current = spec;
    render();
  };

  host.ontoolresult = (params) => accept(params.structuredContent);
  // Initial render from any already-present display data (host replay).
  const replay = host.getDisplayData?.()?.structuredContent;
  if (replay !== undefined) accept(replay);
  render();
}
